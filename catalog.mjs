import {manifest,ok,only,parse,validName} from './schema.mjs'

export const repositoryName = name => typeof name==='string' && /^[\w-]+\/[\w-][\w.-]*$/.test(name)
export const assetName = name => typeof name==='string' && /^[\w.-]{1,120}\.zip$/.test(name)
const digest = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const positive = value => Number.isSafeInteger(value) && value>0
const fields=['repository','repoId','ownerId','subDir','version','arch','releaseId','assetId',
              'byteSize','sha256','tag','asset','manifest','paused']

export function validateFeed(bytes,registry){
  const data=parse(bytes,true)
  if(!registry){
    only(data,['sequence','expiresAt','sha256'])
    ok(positive(data.sequence) && typeof data.expiresAt==='string' &&
       /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,16})?(?:Z|[+-]\d\d:\d\d)$/.test(data.expiresAt) &&
       Date.parse(data.expiresAt)>Date.now() && Array.isArray(data.sha256) && data.sha256.every(digest))
    return
  }
  only(data,['items'])
  ok(Array.isArray(data.items))
  const keys=new Set()
  for(const item of data.items){
    only(item,fields)
    ok(fields.every(key=>Object.hasOwn(item,key)))
    ok(typeof item.manifest==='string')
    const m=manifest(parse(new TextEncoder().encode(item.manifest)))
    ok(m.version===item.version && [m.version,'v'+m.version].includes(item.tag))
    ok(['repoId','ownerId','releaseId','assetId','byteSize'].every(k=>positive(item[k])))
    ok(item.byteSize<=16777216 && digest(item.sha256) && item.paused===false)
    ok(repositoryName(item.repository) && assetName(item.asset) &&
       (item.subDir==='' || validName(item.subDir)) && ['win-x64','win-arm64'].includes(item.arch))
    const key=[m.id,item.version,item.arch].join('/')
    ok(!keys.has(key))
    keys.add(key)
  }
}
