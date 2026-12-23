import fs from 'node:fs'
import crypto from 'node:crypto'
import assert from 'node:assert/strict'
import {validateFeed} from './catalog.mjs'
const publicKey=fs.readFileSync('public.pem')
for(const file of ['registry.json','revoked.json']){
 const bytes=fs.readFileSync(file)
 validateFeed(bytes,file==='registry.json')
 if(process.argv[2]==='--sign'){
   const sig=crypto.sign(null,bytes,fs.readFileSync(process.argv[3]))
   assert(crypto.verify(null,bytes,publicKey,sig))
   fs.writeFileSync(file+'.sig',sig.toString('base64')+'\n')
 }
 assert(crypto.verify(null,bytes,publicKey,Buffer.from(fs.readFileSync(file+'.sig','utf8'),'base64')))
 console.log('PASS signature and structure',file)
}
