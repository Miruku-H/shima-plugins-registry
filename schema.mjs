export function ok(test){ if(!test) throw Error("Invalid SEP v1 / SEP v1 格式错误") }
export function text(v,max=256,informational=false){
  if(!informational)ok(typeof v==='string' && !/^\s*unverified\s*$/i.test(v))
  ok(typeof v==='string'&&v.trim()&&v.length<=max&&!/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|官方精选|已审阅|未经(?:官方)?审核|本地开发|\b(?:official\s*pick|local\s*development)\b|^\s*reviewed\s*$/i.test(v))
}
export function only(obj,keys){ ok(obj && typeof obj==='object' && !Array.isArray(obj) && Object.keys(obj).every(k=>keys.includes(k))) }
export const version = v => typeof v==='string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v)
export const validName = path => typeof path==='string' && path.length<=200 && path.split('/').every(part =>
  /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/.test(part) && !part.endsWith('.') &&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))

export function parse(raw,feed=false){
  ok(raw.length>0 && raw.length<=(feed?2097152:65536))
  const s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw)
  const stack=[]
  for(const m of s.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]/g)){
    const token=m[0]
    if(token==='{'||token==='['){stack.push(new Set()); ok(stack.length<=(feed?14:12))}
    else if(token==='}'||token===']')stack.pop()
    else if(/^\s*:/.test(s.slice(m.index+token.length))){
      let key=JSON.parse(token), set=stack.at(-1)
      ok(!set.has(key)&&key.length<=128);set.add(key)
    } else if(!feed)ok(JSON.parse(token).length<=1024)
  }
  const data=JSON.parse(s,(_key,value)=>{
    if(typeof value==='number')ok(Number.isFinite(value))
    if(typeof value==='string')ok(value.isWellFormed())
    return value
  })
  ok(data && typeof data==='object'&&!Array.isArray(data))
  return data
}
export function manifest(m){
  ok(m.schemaVersion===1&&/^[a-z0-9][a-z0-9-]{1,31}$/.test(m.id)&&validName(m.id)&&!['codex-quota','codex-quota-sample'].includes(m.id))
  text(m.id,32); text(m.version,32)
  ok(version(m.version)&&version(m.minShimaVersion))
  for(const l of ['zh','en']){text(m.name[l],64);text(m.summary[l])}
  text(m.author.name,64)
  ok(Array.isArray(m.slots)&&m.slots.includes('expanded_card')&&new Set(m.slots).size===m.slots.length
    &&m.slots.every(x=>['right_split','expanded_card','transient_notice'].includes(x)))
  const r=m.runtime,a=m.permissions.actions
  only(m,['schemaVersion','id','version','minShimaVersion','name','summary','author','runtime','slots','permissions'])
  only(m.permissions,['actions']);only(m.author,['name']);only(m.name,['zh','en']);only(m.summary,['zh','en'])
  ok(Array.isArray(a)&&(!a.length||r.kind==='stdio'&&a.length===1&&a[0]==='invoke'))
  if(r.kind==='local-json'){
    only(r,['kind','source','field','min','max','unit'])
    text(r.unit,6)
    ok(r.source===1&&Array.isArray(r.field)&&r.field.length>=1&&r.field.length<=6&&
      r.field.every(x=>typeof x==='string'&&/^[a-zA-Z_][\w-]{0,31}$/.test(x))&&
      Number.isFinite(r.min)&&Number.isFinite(r.max)&&r.max>r.min&&Number.isFinite(r.max-r.min)&&
      typeof r.unit==='string'&&/^[a-zA-Z%°\u4e00-\u9fff]{1,6}$/.test(r.unit)&&!m.slots.includes('transient_notice'))
  }else if(r.kind==='file-snapshot'){only(r,['kind','dataVersion']);ok(r.dataVersion===1)}
  else{
    only(r,['kind','protocolMajor','entry'])
    ok(r.kind==='stdio'&&r.protocolMajor===1)
    only(r.entry,['win-x64','win-arm64'])
    for(const arch of ['win-x64','win-arm64']){
      text(r.entry[arch],160)
      ok(validName(r.entry[arch])&&/\.exe$/i.test(r.entry[arch]))
    }
  }
  return m
}
