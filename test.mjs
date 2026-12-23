import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import worker,{request,update,discover} from './worker.mjs'
const repo={id:1,size:1,owner:{id:20},full_name:'sample/plugin',default_branch:'main'}
const meta=JSON.parse(readFileSync('registry.json')).items[0].manifest
function fixture(){
 let snapshot,puts=0,hash='a',partial=false
 const kv={get:async()=>snapshot,put:async(k,v)=>{snapshot=JSON.parse(v);puts++}}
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
 assert.equal(f.state().puts,1)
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
   return decodeURIComponent(url).includes('stars:')?{total_count:3,incomplete_results:false,items:[repo,{...repo,id:2,archived:true},{...repo,id:3,size:0}]}:{total_count:1000,incomplete_results:false,items:[]}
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
test('no binary proxy',async()=>assert.equal((await worker.fetch(new Request('https://example.org/plugins/payload.zip'))).status,404))
