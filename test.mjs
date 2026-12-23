import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import worker,{request,update,discover} from './worker.mjs'
import {validateFeed} from './catalog.mjs'
import {manifest} from './schema.mjs'
const repo={id:1,size:1,owner:{id:20},full_name:'sample/plugin',default_branch:'main'}
const meta=JSON.parse(readFileSync('registry.json')).items[0].manifest
function fixture(){
 const snapshot={}
 let puts=0,hash='a',partial=false
 const kv={
   get:async(k,options)=>options?.type==='text'?JSON.stringify(snapshot[k]):structuredClone(snapshot[k]),
   put:async(k,v)=>{snapshot[k]=JSON.parse(v);puts++}
 }
 async function read(url){
  if(url.includes('search/repositories'))return {incomplete_results:partial,total_count:2,items:[repo,repo]}
  if(url.includes('releases/latest'))return {id:1,tag_name:'v1.0.0',assets:[{id:2,name:'a.zip',state:'uploaded',size:123,digest:hash?'sha256:'+hash.repeat(64):null}]}
  return meta
 }
 return {kv,read,change:()=>hash='b',missing:()=>hash='',partial:()=>partial=true,state:()=>({snapshot,puts})}
}
test('deduplicate and retain last complete snapshot on timeout or incomplete_results',async()=>{
 let f=fixture()
 const index=await update(f.kv,f.read)
 assert.equal(index.items.length,2)
 f.partial()
 await assert.rejects(update(f.kv,f.read),/incomplete/)
 await assert.rejects(update(f.kv,async()=>{throw Error('timeout')}))
 assert.deepEqual(f.state().snapshot.index,index)
 assert.equal(f.state().puts,2)
})
test('same-version replacement is paused and keeps earlier digest even after next scan',async()=>{
 let f=fixture();await update(f.kv,f.read);f.change()
 for(let i=0;i<2;i++)for(const x of (await update(f.kv,f.read)).items){
  assert.equal(x.paused,true);assert.equal(x.sha256,'a'.repeat(64))
 }
})
test('missing digest is information only',async()=>{
 let f=fixture();f.missing();assert.equal((await update(f.kv,f.read)).items[0].sha256,'')
})
test('shard before the search cap, dedupe owners, filter empty and archived',async()=>{
 let calls=0
 let rows=await discover(async url=>{
   calls++
   return decodeURIComponent(url).includes('stars:')?{total_count:3,incomplete_results:false,items:[repo,{...repo,id:2,archived:true},{...repo,id:3,size:0,pushed_at:123}]}:{total_count:1000,incomplete_results:false,items:[]}
 })
 assert.equal(calls,3);assert.equal(rows.length,1)
})
test('bounded rate-limit retry, no partial results or timeout retries',async()=>{
 let attempts=0,waits=0
 const rateLimit=async()=>new Response(null,{status:++attempts<3?429:200})
 assert.equal((await request('test',rateLimit,async()=>waits++)).status,200)
 assert.equal(attempts,3);assert.equal(waits,2)
 await assert.rejects(request('test',async()=>{throw Error('timeout')},async()=>waits++))
 assert.equal(waits,2)
})

test('SEP v1 matches desktop version, trust, control and device rules',()=>{
  const m=manifest(JSON.parse(meta))
  for(const id of ['con','nul','aux','com1','lpt9'])assert.throws(()=>manifest({...m,id}))
  for(const version of ['1234567.0.1','1.0','1.0.-1','1.0.1-beta']){
    assert.throws(()=>manifest({...m,version}))
    assert.throws(()=>manifest({...m,minShimaVersion:version}))
  }
  for(const name of ['未经官方审核','Reviewed','Unverified','a\x7f','b\x81','c\x9f'])
    assert.throws(()=>manifest({...m,name:{...m.name,en:name}}))
  for(const summary of ['3 PRs reviewed','previewed','2 unverified tasks'])
    manifest({...m,summary:{...m.summary,en:summary},minShimaVersion:'1.7.0'})
  const executable=entry=>manifest({...m,runtime:{kind:'stdio',protocolMajor:1,entry:{'win-x64':entry,'win-arm64':entry}}})
  executable('v1.0/demo.exe')
  for(const entry of ['.hidden.exe','..exe','nul/test.exe','a.'.repeat(4)+'/demo.exe','a'.repeat(101)+'/demo.exe'])
    assert.throws(()=>executable(entry))
})

test('strict signed feed validation rejects lock drift and duplicate keys',()=>{
  const raw=readFileSync('registry.json'),item=JSON.parse(raw).items[0]
  validateFeed(raw,true)
  const validate=rows=>validateFeed(Buffer.from(JSON.stringify({items:rows})),true)
  for(const change of [{byteSize:16777217},{repoId:0},{repository:'a/../b'},{asset:'x.ZIP'},
    {asset:'x'.repeat(121)+'.zip'},{paused:true},{paused:0},{subDir:'../'},{subDir:'con'},{tag:'latest'},{extra:1}]){
    assert.throws(()=>validate([{...item,...change}]))
  }
  assert.throws(()=>validate([item,item]))
  assert.throws(()=>validateFeed(Buffer.from('{"items":[],"items":[]}'),true))
  assert.throws(()=>validateFeed(Buffer.from('{"items":[],"extra":0}'),true))
})

test('history migration preserves pins, does not retain manifest bodies and never evicts a lock',async()=>{
  const f=fixture(),{items}=await update(f.kv,f.read)
  const snapshot=f.state().snapshot
  snapshot.snapshot={index:snapshot.index,history:{'1::1.0.0:win-x64':items[0]}}
  delete snapshot.history
  delete snapshot.index
  f.change()
  const changed=await update(f.kv,f.read)
  assert.equal(changed.items[0].paused,true)
  assert(!JSON.stringify(snapshot.history).includes('runtime'))
  const pin=snapshot.history['1::1.0.0:win-x64']
  assert.equal(pin.manifestSha256.length,64)
  for(let i=0;i<254;i++)snapshot.history['1::2.0.'+i+':win-x64']=pin
  const read=async url=>{
    const result=await f.read(url)
    if(result.tag_name)result.tag_name='v3.0.0'
    return typeof result==='string'?result.replace('1.0.0','3.0.0'):result
  }
  const capped=await update(f.kv,read)
  assert.equal(Object.keys(snapshot.history).length,256)
  assert(capped.items.every(row=>!row.sha256))
  assert.deepEqual(snapshot.history['1::1.0.0:win-x64'],pin)
})

test('denied repository is isolated, tag reference is explicit and invalid assets stay source only',async()=>{
  for(const name of ['file.ZIP','a'.repeat(121)+'.zip']){
    const f=fixture()
    const result=await update(f.kv,async url=>{
      if(url.includes('search/repositories'))return {incomplete_results:false,total_count:2,
        items:[{...repo,id:5,full_name:'denied/plugin'},repo]}
      if(url.includes('denied/'))throw Error('upstream 451')
      const x=await f.read(url)
      if(x.assets)x.assets[0].name=name
      else assert.match(url,/\/refs\/tags\/v1\.0\.0\//)
      return x
    })
    assert.equal(result.items.length,2)
    assert(result.items.every(x=>!x.sha256))
  }
})

test('a long release history is bounded and cannot starve an unrelated author',async()=>{
  const f=fixture()
  let version
  const read=async url=>{
    if(url.includes('search/repositories'))return {incomplete_results:false,total_count:2,
      items:[repo,{...repo,id:2,owner:{id:8},full_name:'other/plugin'}]}
    const x=await f.read(url)
    if(url.includes('other/plugin'))return x
    if(x.tag_name)x.tag_name='v'+version
    return typeof x==='string'?x.replace('1.0.0',version):x
  }
  let rows
  for(let n=0;n<140;n++){
    version='1.0.'+n
    rows=(await update(f.kv,read)).items
  }
  const {history}=f.state().snapshot
  assert.equal(Object.keys(history).length,258)
  assert(Buffer.byteLength(JSON.stringify(history))<100000)
  assert(rows.filter(x=>x.repoId===1).every(x=>!x.sha256))
  assert.equal(rows.filter(x=>x.repoId===2&&x.sha256).length,2)
  assert(history['1::1.0.0:win-x64'])
})

test('optional API authorization is never forwarded to other hosts',async()=>{
  let count=0
  for(const host of ['api.github.com','raw.githubusercontent.com','api.github.com.example.org'])
    await request('https://'+host+'/',async (_url,init)=>{
      if(init.headers.Authorization)count++
      assert.equal(!!init.headers.Authorization,host==='api.github.com')
      return new Response(null)
    },undefined,'fixture')
  assert.equal(count,1)
})

test('index reads do not load history, HEAD closes streams and signed responses avoid independent caches',async t=>{
  const f=fixture(),index=await update(f.kv,f.read)
  const response=await worker.fetch(new Request('https://example.org/plugins/community-index.json'),{PLUGINS:{
    get:async(key,opts)=>{assert.equal(key,'index');return f.kv.get(key,opts)}
  }})
  assert.deepEqual(await response.json(),index)
  let cancelled=0
  t.mock.method(globalThis,'fetch',async ()=>new Response(new ReadableStream({cancel:()=>cancelled++})))
  for(const file of ['registry.json','revoked.json.sig']){
    const head=await worker.fetch(new Request('https://example.org/plugins/'+file,{method:'HEAD'}))
    assert.equal(head.headers.get('Cache-Control'),'no-store')
    assert.equal(head.body,null)
  }
  assert.equal(cancelled,2)
})

test('no binary proxy',async()=>assert.equal((await worker.fetch(new Request('https://example.org/plugins/payload.zip'))).status,404))
