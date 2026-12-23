function ok(test){ if(!test) throw Error("Invalid SEP v1 / SEP v1 格式错误") }
function text(v,max=256){
  ok(typeof v==='string'&&v.trim()&&v.length<=max&&!/[\x00-\x1f\u202a-\u202e\u2066-\u2069]|官方精选|已审阅|未经审核|本地开发|official\s*pick|reviewed|unverified|local\s*development/i.test(v))
}
function only(obj,keys){ ok(Object.keys(obj).every(k=>keys.includes(k))) }
export function parse(raw){
  ok(raw.length>0 && raw.length<=65536)
  const s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw)
  const data=JSON.parse(s), stack=[]
  for(const m of s.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]/g)){
    const token=m[0]
    if(token==='{'||token==='['){stack.push(new Set()); ok(stack.length<=12)}
    else if(token==='}'||token===']')stack.pop()
    else if(/^\s*:/.test(s.slice(m.index+token.length))){
      let key=JSON.parse(token), set=stack.at(-1)
      ok(!set.has(key)&&key.length<=128);set.add(key)
    } else ok(JSON.parse(token).length<=1024)
  }
  ok(data && typeof data==='object'&&!Array.isArray(data))
  return data
}
export function manifest(m){
  ok(m.schemaVersion===1&&/^[a-z0-9][a-z0-9-]{1,31}$/.test(m.id)&&!['codex-quota','codex-quota-sample'].includes(m.id))
  text(m.id,32); text(m.version,32)
  ok(/^\d+\.\d+\.\d+$/.test(m.version)&&m.minShimaVersion==='1.6.0')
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
      ok(/^(?:[\w-]+\/)*[\w.-]+\.exe$/i.test(r.entry[arch])&&!/(?:^|\/)(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|\/)/i.test(r.entry[arch]))
    }
  }
  return m
}
