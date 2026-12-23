import fs from 'node:fs'
import crypto from 'node:crypto'
import assert from 'node:assert/strict'
import {manifest,parse} from './schema.mjs'
const publicKey=fs.readFileSync('public.pem')
for(const file of ['registry.json','revoked.json']){
 const bytes=fs.readFileSync(file)
 const data=JSON.parse(bytes)
 if(file==='registry.json'){
   const keys=new Set()
   for(const item of data.items){
     const m=manifest(parse(Buffer.from(item.manifest)))
     assert.equal(m.version,item.version)
     for(const k of ['repoId','ownerId','releaseId','assetId','byteSize'])assert(Number.isSafeInteger(item[k])&&item[k]>0)
     assert(/^[a-f0-9]{64}$/.test(item.sha256)&&typeof item.subDir==='string'&&['win-x64','win-arm64'].includes(item.arch))
     const id=[m.id,item.version,item.arch].join('/')
     assert(!keys.has(id));keys.add(id)
   }
 }else{
   assert(Number.isSafeInteger(data.sequence)&&data.sequence>0&&Date.parse(data.expiresAt)>Date.now())
   assert(data.sha256.every(x=>/^[a-f0-9]{64}$/.test(x)))
 }
 if(process.argv[2]==='--sign'){
   const sig=crypto.sign(null,bytes,fs.readFileSync(process.argv[3]))
   assert(crypto.verify(null,bytes,publicKey,sig))
   fs.writeFileSync(file+'.sig',sig.toString('base64')+'\n')
 }
 assert(crypto.verify(null,bytes,publicKey,Buffer.from(fs.readFileSync(file+'.sig','utf8'),'base64')))
 console.log('PASS signature and structure',file)
}
