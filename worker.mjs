import {parse,manifest} from './schema.mjs'
const base='https://api.github.com/repos/'
const headers={'User-Agent':'Shima-Discovery/1','Accept':'application/vnd.github+json'}
const maxBytes=2*1024*1024
// The unauthenticated Search API can be shared with other edge tenants. Only retry
// explicit temporary HTTP responses. Never commit partial results after a timeout.
export async function request(url,send=fetch,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
  for(let attempt=0;;attempt++){
    const r=await send(url,{headers,redirect:'manual',signal:AbortSignal.timeout(10000)})
    if(attempt>=2||![403,429,500,502,503,504].includes(r.status))return r
    const seconds=Number(r.headers.get('Retry-After'))||Math.ceil(Number(r.headers.get('X-RateLimit-Reset'))-Date.now()/1000)
    if(seconds>65)return r
    await r.body?.cancel()
    await wait((seconds>0?seconds+1:3+attempt*6)*1000)
  }
}
async function get(url,optional=false,raw=false){
  const r=await request(url)
  if(optional&&r.status===404)return null
  if(!r.ok)throw Error('upstream '+r.status)
  const reader=r.body.getReader(), chunks=[]
  let length=0
  for(;;){
    const {done,value}=await reader.read()
    if(done)break
    length+=value.length
    if(length>(raw?65536:maxBytes)){await reader.cancel();throw Error('size')}
    chunks.push(value)
  }
  const data=await new Blob(chunks).text()
  return raw?data:JSON.parse(data)
}
export async function discover(read=get,now=Date.now()){
  const found=new Map()
  async function search(filter='',lo=1199145600000,hi=now,depth=0){
    if(depth>40)throw Error('unsplittable')
    const date=t=>new Date(t).toISOString().replace(/\.\d+Z$/,'Z')
    const q='topic:shima-plugin '+filter+' created:'+date(lo)+'..'+date(hi)
    const url='https://api.github.com/search/repositories?per_page=100&q='+encodeURIComponent(q)
    let total
    for(let page=1;page<=10;page++){
      const data=await read(url+'&page='+page)
      if(data.incomplete_results!==false||!Number.isSafeInteger(data.total_count)||!Array.isArray(data.items))throw Error('incomplete')
      if(total!==undefined&&total!==data.total_count)throw Error('search changed')
      total=data.total_count
      if(total>=950){
        if(!filter){await search('stars:0',lo,hi,depth+1);await search('stars:>=1',lo,hi,depth+1)}
        else {
          const mid=Math.floor((lo+hi)/2000)*1000
          if(mid<lo||mid>=hi)throw Error('shard limit')
          await search(filter,lo,mid,depth+1);await search(filter,mid+1000,hi,depth+1)
        }
        return
      }
      if(data.items.length!==Math.min(100,total-(page-1)*100))throw Error('short page')
      for(const r of data.items)if(!r.archived&&!r.disabled&&(r.size>0||r.pushed_at)&&r.owner?.id&&r.id&&
        /^[\w-]+\/[\w.-]+$/.test(r.full_name))found.set(r.id,r)
      if(page*100>=total)return
    }
  }
  await search()
  return Array.from(found.values()).sort((a,b)=>a.id-b.id)
}
async function inspect(repo,read){
  const repository=repo.full_name
  const release=await read(base+repository+'/releases/latest',true)
  const ref=release?.tag_name??repo.default_branch
  if(!/^[\w.-]{1,100}$/.test(ref))return []
  const raw=await read('https://raw.githubusercontent.com/'+repository+'/'+ref+'/shima-plugin.json',true,true)
  if(!raw)return []
  let m
  try {m=manifest(parse(new TextEncoder().encode(raw)))}catch{return []}
  const assets=release?.assets?.filter(a=>a.state==='uploaded'&&/^[\w.-]+\.zip$/i.test(a.name))??[]
  const result=[]
  for(const arch of ['win-x64','win-arm64']){
    const a=assets.find(x=>x.name.includes(arch))??(assets.length===1&&!/win-(arm64|x64)/i.test(assets[0].name)?assets[0]:null)
    const digest=a?.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1]
    const ok=digest&&a.size>0&&a.size<=16777216&&['v'+m.version,m.version].includes(ref)
    result.push({repository,repoId:repo.id,ownerId:repo.owner.id,subDir:'',version:m.version,arch,
      releaseId:release?.id??0,assetId:a?.id??0,byteSize:a?.size??0,sha256:ok?digest:'',
      tag:ref,asset:a?.name??'',manifest:raw,paused:false})
  }
  return result
}
export async function update(kv,read=get){
  const previous=await kv.get('snapshot','json')??{history:{}}
  const history={...previous.history},counts=new Map(),items=[]
  for(const repo of await discover(read)){
    const owner=repo.owner.id
    if((counts.get(owner)??0)>=3)continue
    const matches=await inspect(repo,read)
    if(!matches.length)continue
    counts.set(owner,(counts.get(owner)??0)+1)
    for(let row of matches){
      const key=[row.repoId,row.subDir,row.version,row.arch].join(':')
      const old=history[key]
      if(old&&(old.paused||old.sha256!==row.sha256||old.ownerId!==row.ownerId||old.manifest!==row.manifest)){
        row={...old,paused:true}
        console.warn('Release changed. Distribution suspended',key)
      }
      if(row.sha256)history[key]=row
      items.push(row)
    }
  }
  const index={updatedAt:new Date().toISOString(),items}
  if(new TextEncoder().encode(JSON.stringify(index)).length>maxBytes)throw Error('index full')
  await kv.put('snapshot',JSON.stringify({history,index}))
  return index
}
export default {
  async scheduled(event,env){
    try { await update(env.PLUGINS) }
    catch(e){
      const reason=/^(upstream \d+|incomplete|search changed|short page|shard limit|index full|size)$/.test(e.message)?e.message:e.name
      await env.PLUGINS.put('last-failure',JSON.stringify({at:event.scheduledTime,reason}))
      throw e
    }
  },
  async fetch(req,env,ctx){
    const path=new URL(req.url).pathname
    if(!['GET','HEAD'].includes(req.method)||!/^\/plugins\/(community-index\.json|(?:registry|revoked)\.json(?:\.sig)?)$/.test(path))return new Response(null,{status:404})
    const name=path.slice(9)
    const h={'Content-Type':name.endsWith('.sig')?'text/plain':'application/json; charset=utf-8','Cache-Control':'public, max-age=300','X-Content-Type-Options':'nosniff'}
    if(name==='community-index.json'){
      const snapshot=await env.PLUGINS.get('snapshot',{type:'json',cacheTtl:300})
      if(!snapshot?.index)return new Response(null,{status:503})
      return new Response(req.method==='GET'?JSON.stringify(snapshot.index):null,{headers:h})
    }
    const upstream=await fetch('https://raw.githubusercontent.com/Miruku-H/shima-plugins-registry/main/'+name,{redirect:'manual',cf:{cacheEverything:true,cacheTtl:300}})
    return upstream.ok?new Response(req.method==='GET'?upstream.body:null,{headers:h}):new Response(null,{status:502})
  }
}
