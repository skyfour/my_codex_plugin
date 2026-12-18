import { MASK, redact } from './secrets.mjs';

const credentialHeader=/^(authorization|proxy-authorization|cookie|set-cookie)$/i;

// A credential sent by the runtime (e.g. a Basic header) can also be echoed
// in the response, a script log or a later request in the same run.
function protectCredentials(value,secrets) {
  const hide=text=>{
    secrets.add(text);
    if(/^(Basic|Bearer) /i.test(text))secrets.add(text.slice(text.indexOf(' ')+1));
    return MASK;
  };
  const visit=v=>{
    if(Array.isArray(v))return v.map(visit);
    if(!v||typeof v!=='object')return v;
    return Object.fromEntries(Object.entries(v).map(([key,entry])=>{
      const credential=credentialHeader.test(key)||(key==='value'&&credentialHeader.test(v.key));
      return [key,credential&&typeof entry==='string'?hide(entry):visit(entry)];
    }));
  };
  return visit(value);
}

function redactBytes(base64,needles) {
  if(!base64||!needles.length)return base64;
  // Latin-1 maps every byte 1:1. Never search the Base64 alphabet itself.
  const bytes=Buffer.from(base64,'base64').toString('latin1');
  let clean=bytes;
  // U+0100 is outside Latin-1, so subsequent secrets cannot match the marker.
  for(const needle of needles)clean=clean.replaceAll(needle,'\u0100');
  return clean===bytes?base64:Buffer.from(clean.replaceAll('\u0100','[REDACTED]'),'latin1').toString('base64');
}

export function sanitizeRun(run,secretValues) {
  // Keep lookup keys and lifecycle fields out of substring matching. A
  // one-character cookie must not turn a completed run into a new SQLite row.
  const {id,status,collectionId,itemId,environmentId,createdAt,completedAt,responses,...rest}=run;
  const secrets=new Set(secretValues.filter(v=>v!=null).map(String));
  // The final jar can omit cookies rotated or removed earlier in the run.
  for(const response of responses)for(const cookie of response.cookies||[]){
    if(cookie?.value!=null)secrets.add(String(cookie.value));
  }
  const protectedRun=protectCredentials({
    ...rest,responses:responses.map(({bodyBase64,itemId,...response})=>response)
  },secrets);
  secrets.delete('');
  // JSON responses can echo a known value with escaped quotes or newlines.
  for(const value of [...secrets])secrets.add(JSON.stringify(value).slice(1,-1));
  const values=[...secrets].sort((a,b)=>b.length-a.length);
  const clean=redact(protectedRun,values);
  const needles=values.map(s=>Buffer.from(s).toString('latin1'));
  clean.responses.forEach((response,index)=>{
    const source=responses[index];
    response.itemId=source.itemId;
    response.bodyBase64=redactBytes(source.bodyBase64,needles);
    if(response.body!==source.body||response.bodyBase64!==source.bodyBase64)response.bodyRedacted=true;
  });
  return {id,status,collectionId,itemId,environmentId,createdAt,completedAt,...clean};
}

const mimeType=response=>response.headers?.find(h=>h.key?.toLowerCase()==='content-type')?.value?.split(';')[0].trim().toLowerCase();

// Bridge the short interval between worker completion and the sending tab's
// next poll. Keep only differences, never requests, cookies or script output.
export class LiveResponses {
  #entries=new Map();

  retain(previewKey,{id,responses},history) {
    const bodies=new Map();
    responses.forEach((response,index)=>{
      const saved=history.responses[index];
      const mime=mimeType(response);
      if(saved.bodyRedacted||mime!==mimeType(saved)){
        bodies.set(index,{body:response.body,bodyBase64:response.bodyBase64,mime});
      }
    });
    if(!bodies.size)return;
    // Each worker already limits its complete result to 50 MiB.
    if(this.#entries.size>=4)this.#forget(this.#entries.keys().next().value);
    const timer=setTimeout(()=>this.#forget(id),30_000).unref();
    this.#entries.set(id,{previewKey,bodies,timer});
  }

  apply(previewKey,run) {
    const entry=this.#entries.get(run.id);
    if(!entry||entry.previewKey!==previewKey)return run;
    for(const [index,original] of entry.bodies){
      const response=run.responses[index];
      if(!response)continue;
      Object.assign(response,original);
      delete response.bodyRedacted;
    }
    return run;
  }

  #forget(id) {
    clearTimeout(this.#entries.get(id)?.timer);
    this.#entries.delete(id);
  }

  clear() {
    for(const id of this.#entries.keys())this.#forget(id);
  }
}
