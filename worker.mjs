import {parse,manifest} from './schema.mjs'
import {assetName,repositoryName} from './catalog.mjs'
const base='https://api.github.com/repos/'
const headers={'User-Agent':'Shima-Discovery/1','Accept':'application/vnd.github+json'}
const maxBytes=2*1024*1024
// The unauthenticated Search API can be shared with other edge tenants. Only retry
// explicit temporary HTTP responses. Never commit partial results after a timeout.
export async function request(url,send=fetch,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),token){
  for(let attempt=0;;attempt++){
    const auth=token && new URL(url).origin==='https://api.github.com'
    const r=await send(url,{headers:auth?{...headers,Authorization:'Bearer '+token}:headers,redirect:'manual',signal:AbortSignal.timeout(10000)})
    if(attempt>=2||![403,429,500,502,503,504].includes(r.status))return r
    const seconds=Number(r.headers.get('Retry-After'))||Math.ceil(Number(r.headers.get('X-RateLimit-Reset'))-Date.now()/1000)
    if(seconds>65)return r
    await r.body?.cancel()
    await wait((seconds>0?seconds+1:3+attempt*6)*1000)
  }
}
async function get(url,optional=false,raw=false,token){
  const r=await request(url,fetch,undefined,token)
  if(!r.ok){
    await r.body?.cancel()
    if(optional&&r.status===404)return null
    if(r.status===429 || r.status===403 && r.headers.get('X-RateLimit-Remaining')==='0')throw Error('rate limit')
    throw Error('upstream '+r.status)
  }
  const reader=r.body.getReader(), chunks=[]
  let length=0
  for(;;){
    const {done,value}=await reader.read()
    if(done)break
    length+=value.length
    if(length>(raw?65536:maxBytes)){await reader.cancel();throw Error('size')}
    chunks.push(value)
  }
  const buffer=await new Blob(chunks).arrayBuffer()
  try{
    const data=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer)
    return raw?data:JSON.parse(data)
  }catch{throw Error('invalid response')}
}
export async function discover(read=get,now=Date.now()){
  const found=new Map()
  async function search(filter='',lo=1199145600000,hi=Math.floor(now/1000)*1000,depth=0){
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
      for(const r of data.items)if(!r.archived&&!r.disabled&&r.size>0&&Number.isSafeInteger(r.owner?.id)&&r.owner.id>0&&
        Number.isSafeInteger(r.id)&&r.id>0&&repositoryName(r.full_name))found.set(r.id,r)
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
  if(typeof ref!=='string'||!/^[\w-][\w.-]{0,99}$/.test(ref))return []
  const refPath=(release?'refs/tags/':'refs/heads/')+ref
  const raw=await read('https://raw.githubusercontent.com/'+repository+'/'+refPath+'/shima-plugin.json',true,true)
  if(!raw)return []
  let m
  try {m=manifest(parse(new TextEncoder().encode(raw)))}catch{return []}
  const assets=Array.isArray(release?.assets)?release.assets.filter(a=>a?.state==='uploaded'&&assetName(a.name)):[]
  const result=[]
  for(const arch of ['win-x64','win-arm64']){
    const a=assets.find(x=>x.name.includes(arch))??(assets.length===1&&!/win-(arm64|x64)/i.test(assets[0].name)?assets[0]:null)
    const digest=typeof a?.digest==='string'&&a.digest.match(/^sha256:([a-f0-9]{64})$/)?.[1]
    const validSize=Number.isSafeInteger(a?.size)&&a.size>0&&a.size<=16777216
    const ok=digest&&Number.isSafeInteger(a.id)&&a.id>0&&Number.isSafeInteger(release?.id)&&release.id>0&&
      validSize&&['v'+m.version,m.version].includes(ref)
    result.push({repository,repoId:repo.id,ownerId:repo.owner.id,subDir:'',version:m.version,arch,
      releaseId:release?.id??0,assetId:a?.id??0,byteSize:validSize?a.size:0,sha256:ok?digest:'',
      tag:ref,asset:a?.name??'',manifest:raw,paused:false})
  }
  return result
}
const encoder=new TextEncoder()
const rowKey=row=>[row.repoId,row.subDir,row.version,row.arch].join(':')
const bytes=value=>encoder.encode(JSON.stringify(value)).length
async function compact(row){
  const hash=await crypto.subtle.digest('SHA-256',encoder.encode(row.manifest))
  const manifestSha256=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('')
  return {sha256:row.sha256,manifestSha256,ownerId:row.ownerId,paused:row.paused}
}

export async function update(kv,read=get){
  // Migrate the previous combined value once. The HTTP handler never reads history.
  let history=await kv.get('history','json')
  const legacy=history?null:await kv.get('snapshot','json')
  const previous=await kv.get('index','json') ?? legacy?.index
  const indexed=new Map((previous?.items??[]).map(row=>[rowKey(row),row]))
  history??={}
  if(legacy)for(const [key,row] of Object.entries(legacy.history)){
    history[key]=await compact(row)
    delete legacy.history[key]
  }
  const counts=new Map(),locked=new Map()
  let total=0
  for(const key of Object.keys(history)){
    const repo=Number(key.split(':',1)[0])
    locked.set(repo,(locked.get(repo)??0)+1)
    total++
  }
  const index={updatedAt:new Date().toISOString(),items:[]}
  let size=bytes(index)
  for(const repo of await discover(read)){
    const owner=repo.owner.id
    if((counts.get(owner)??0)>=3)continue
    let matches
    try { matches=await inspect(repo,read) }
    catch(e){
      // A single unavailable repository cannot prevent unrelated updates.
      // Keep the previous complete snapshot on global outages and timeouts.
      if(!/^(?:upstream (?:3\d\d|4(?!01|29)\d\d)|size|invalid response)$/.test(e.message))throw e
      continue
    }
    if(!matches.length)continue
    counts.set(owner,(counts.get(owner)??0)+1)
    const rows=[]
    for(let row of matches){
      const key=rowKey(row),old=history[key]
      const pin=await compact(row)
      if(old&&(old.paused||old.sha256!==pin.sha256||old.ownerId!==pin.ownerId||old.manifestSha256!==pin.manifestSha256)){
        if(!old.paused)console.warn('Release changed. Distribution suspended',key)
        old.paused=true
        row={...(indexed.get(key)??row),sha256:old.sha256,paused:true}
      }else if(!old&&row.sha256){
        // Never evict an established lock to admit a new version.
        const count=locked.get(repo.id)??0
        if(count>=256 || total>=32768)row={...row,sha256:''}
        else {history[key]=pin;locked.set(repo.id,count+1);total++}
      }
      rows.push(row)
    }
    const needed=bytes(rows)-2+(index.items.length?1:0)
    if(size+needed<=maxBytes){index.items.push(...rows);size+=needed}
  }
  await kv.put('history',JSON.stringify(history))
  await kv.put('index',JSON.stringify(index))
  return index
}
export default {
  async scheduled(event,env){
    try { await update(env.PLUGINS,(url,optional,raw)=>get(url,optional,raw,env.GITHUB_TOKEN)) }
    catch(e){
      const reason=/^(upstream \d+|rate limit|incomplete|search changed|short page|shard limit|index full|size)$/.test(e.message)?e.message:e.name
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
      const index=await env.PLUGINS.get('index',{type:'text',cacheTtl:300})
      if(!index)return new Response(null,{status:503})
      return new Response(req.method==='GET'?index:null,{headers:h})
    }
    // Do not cache detached signatures independently of their JSON payloads.
    h['Cache-Control']='no-store'
    const upstream=await fetch('https://raw.githubusercontent.com/Miruku-H/shima-plugins-registry/main/'+name,
      {redirect:'manual',cache:'no-store'})
    if(!upstream.ok || req.method==='HEAD')await upstream.body?.cancel()
    return upstream.ok?new Response(req.method==='GET'?upstream.body:null,{headers:h}):new Response(null,{status:502})
  }
}
