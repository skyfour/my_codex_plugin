import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {redact,MASK} from '../src/secrets.mjs';
import {Store} from '../src/store.mjs';
import {ApiService} from '../src/service.mjs';
import {invoke} from '../src/tools.mjs';
import {LiveResponses,sanitizeRun} from '../src/run-results.mjs';
const memory=()=>{const m=new Map();return{async set(k,v){m.set(k,v);},async get(k){return m.get(k);},async delete(k){m.delete(k);}};};
async function setup(t){const dir=await mkdtemp(join(tmpdir(),'api-security-'));const store=new Store(dir,memory()),service=new ApiService(store);t.after(async()=>{await service.close();store.close();await rm(dir,{recursive:true,force:true});});return{dir,store,service};}
test('redaction preserves property names, numbers and escaped strings',()=>{
  assert.deepEqual(redact({id:'id',time:123,body:'quote"\n123'},['id','123','quote"\n']),{id:MASK,time:123,body:MASK+MASK});
});
test('JSON-escaped secrets are removed from both stored body representations',()=>{
  const value='fixture"\\\n'+randomUUID(),body=JSON.stringify({value});
  const response={body,bodyBase64:Buffer.from(body).toString('base64')};
  const [stored]=sanitizeRun({responses:[response]},[value]).responses;
  assert.equal(JSON.parse(stored.body).value,MASK);
  assert.equal(JSON.parse(Buffer.from(stored.bodyBase64,'base64').toString()).value,'[REDACTED]');
});
test('rotated cookies are hidden throughout history while live bodies stay intact',async t=>{
  const {service,store}=await setup(t);
  const values=[randomUUID(),randomUUID()],previewKey=randomUUID();
  const server=http.createServer((req,res)=>{
    const value=values[req.url==='/first'?0:1];
    res.setHeader('Set-Cookie','sid='+value+'; Path=/');
    res.end(value);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const doc=await service.put({kind:'collection',data:{info:{name:'Rotate cookies'},
    item:['first','second'].map(name=>({name,request:{url:'http://127.0.0.1:'+server.address().port+'/'+name},
      event:[{listen:'test',script:{exec:['console.log(pm.response.text());']}}]}))}});
  const {runId}=await service.start({collectionId:doc.id,previewKey});
  await service.active.get(runId).completion;
  const live=await service.liveResult({runId,previewKey});
  assert.deepEqual(live.responses.map(r=>r.body),values);
  const history=store.getRun(runId);
  assert.equal(history.status,'completed');
  assert.equal(history.logs.length,2);
  for(const value of values){
    assert.ok(!JSON.stringify(history).includes(value));
    assert.ok(!JSON.stringify(await service.result({runId})).includes(value));
    for(const r of history.responses)assert.ok(!Buffer.from(r.bodyBase64,'base64').includes(value));
  }
});
test('preview entries expire, evict and clear without altering redacted history',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const cache=new LiveResponses(),key=randomUUID();
  const response={body:'A',bodyBase64:'QQ==',headers:[{key:'Content-Type',value:'image/png'}]};
  const history=id=>sanitizeRun({id,responses:[response]},['A','E','-']);
  const read=id=>cache.apply(key,history(id)).responses[0];
  for(let id=1;id<=5;id++)cache.retain(key,{id,responses:[response]},history(id));
  assert.equal(read(1).body,MASK);
  assert.equal(read(2).body,'A');
  assert.equal(read(2).mime,'image/png');
  assert.equal(Buffer.from(history(2).responses[0].bodyBase64,'base64').toString(),'[REDACTED]');
  t.mock.timers.tick(30_001);
  assert.equal(read(2).body,MASK);
  cache.retain(key,{id:6,responses:[response]},history(6));
  assert.equal(read(6).body,'A');
  cache.clear();
  assert.equal(read(6).body,MASK);
});
test('a masked content type alone restores the preview MIME without flagging the body',()=>{
  const cache=new LiveResponses(),key=randomUUID();
  const run={id:'mime',responses:[{body:'{}',headers:[{key:'Content-Type',value:'application/json; charset=utf-8'}]}]};
  const history=sanitizeRun(run,['json']);
  assert.equal(history.responses[0].bodyRedacted,undefined);
  assert.ok(!history.responses[0].headers[0].value.includes('json'));
  cache.retain(key,run,history);
  const [response]=cache.apply(key,structuredClone(history)).responses;
  assert.equal(response.mime,'application/json');
  assert.equal(response.body,'{}');
  assert.equal(response.bodyRedacted,undefined);
  cache.clear();
});
test('short secrets cannot change run identity, lifecycle, or unrelated bytes via Base64',async t=>{
  const {service,store}=await setup(t);
  const bytes=Buffer.from([0xff,0x00,0x05,0x80]); // /wAFgA== contains A, the payload does not.
  const server=http.createServer((req,res)=>res.end(bytes));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const doc=await service.put({kind:'collection',id:'test-collection',data:{
    info:{name:'Fixture'},variable:['-','e','A'].map((value,i)=>({key:'s'+i,type:'secret',value})),
    item:[{id:'my-request',request:{url:'http://127.0.0.1:'+server.address().port}}]
  }});
  const {runId}=await service.start({collectionId:doc.id,itemId:'my-request'});
  await service.active.get(runId).completion;
  const run=await service.result({runId,includeBodies:true});
  assert.equal(run.status,'completed');
  assert.equal(run.collectionId,doc.id);
  assert.equal(run.itemId,'my-request');
  assert.equal(run.responses[0].itemId,run.itemId);
  assert.ok(Number.isFinite(Date.parse(run.completedAt)));
  assert.deepEqual(store.listRuns().map(r=>r.id),[runId]);
  assert.deepEqual(Buffer.from(run.responses[0].bodyBase64,'base64'),bytes);
});
test('a live draft keeps response text and bytes intact without exposing request credentials or changing history',async t=>{
  const {service,store}=await setup(t);
  const token=randomUUID();
  const body=JSON.stringify({id:123,token,text:'例子'})+'\r\n';
  const server=http.createServer((req,res)=>{
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('Set-Cookie','sid=synthetic-cookie; Path=/');
    res.end(body);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  await service.put({kind:'globals',data:{values:[{key:'flag',value:'1',type:'secret'}]}});
  const previewKey=randomUUID();
  const {runId}=await invoke(service,'api_run_draft',{previewKey,item:{name:'Draft',request:{
    url:'http://127.0.0.1:'+server.address().port,header:[{key:'Authorization',value:'Bearer '+token}]
  }}});
  await service.active.get(runId).completion;
  const read=key=>invoke(service,'api_run_live_result',{runId,previewKey:key});
  const live=await read(previewKey);
  assert.equal(live.status,'completed');
  const {body:text,bodyBase64,...metadata}=live.responses[0];
  assert.equal(text,body);
  assert.deepEqual(Buffer.from(bodyBase64,'base64'),Buffer.from(body));
  assert.ok(!JSON.stringify(metadata).includes(token));
  assert.doesNotMatch(JSON.stringify(metadata),/synthetic-cookie/);
  const history=await invoke(service,'api_run_result',{runId,includeBodies:true});
  assert.deepEqual(await read(randomUUID()),history);
  assert.deepEqual(store.getRun(runId),history);
  assert.ok(!store.workspaceIdentity().includes(token));
  assert.doesNotMatch(store.workspaceIdentity(),/synthetic-cookie/);
  assert.ok(!store.workspaceIdentity().includes(previewKey));
  assert.ok(!Buffer.from(history.responses[0].bodyBase64,'base64').includes(token));
  await assert.rejects(invoke(service,'api_run_result',{runId,includeBodies:true,previewKey}));
});
test('a concurrent sensitivity change is preserved and prevents plaintext script persistence',async t=>{
  const {store,service}=await setup(t);
  const original=await store.put('environment','dev',{values:[{key:'token',type:'string',value:'v0'}]},0);
  await store.put('environment','dev',{values:[{key:'token',type:'secret',value:'v0'}]},1);
  const run={errors:[],variableChanges:[]},s=[];
  await service.persistScope('environment','dev',original,[{key:'token',type:'string',value:'new-token'}],run,s);
  assert.match(run.errors[0].message,/VARIABLE_CONFLICT/);
  assert.equal((await store.get('environment','dev')).data.values[0].type,'secret');
  assert.ok(s.includes('new-token'));assert.equal(store.row('environment','dev').data.includes('new-token'),false);
});
test('Basic credentials and session cookies are protected in history, SQLite and replay',async t=>{
  const {store,service,dir}=await setup(t),password='secret-password-123',basic=Buffer.from('alice:'+password).toString('base64');
  const server=http.createServer((req,res)=>{res.setHeader('Set-Cookie','token='+password+'; Path=/');res.setHeader('Content-Type','application/json');res.end(JSON.stringify({authorization:req.headers.authorization,cookie:req.headers.cookie}));});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
  await service.put({kind:'environment',id:'dev',data:{values:[{key:'password',type:'secret',value:password}]}});
  const doc=await service.put({kind:'collection',data:{info:{name:'Secure'},item:[{name:'Auth',request:{url:'http://127.0.0.1:'+server.address().port,auth:{type:'basic',basic:[{key:'username',value:'alice'},{key:'password',value:'{{password}}'}]}}}]}});
  for(let n=0;n<2;n++){
    const {runId}=await service.start({collectionId:doc.id,environmentId:'dev'});
    let result;for(let i=0;i<200;i++){result=await service.result({runId,includeBodies:true});if(result.status!=='running')break;await new Promise(r=>setTimeout(r,30));}
    assert.equal(result.status,'completed',JSON.stringify(result.errors));
    assert.equal(JSON.stringify(result).includes(password),false);assert.equal(JSON.stringify(result).includes(basic),false);
    assert.equal(Buffer.from(result.responses[0].bodyBase64,'base64').toString().includes(basic),false);
  }
  assert.equal(store.row('cookies','default').data.includes(password),false);
  assert.equal((await store.get('cookies','default',{reveal:true})).data.cookies[0].value,password);
  assert.equal((await readFile(join(dir,'workspace.sqlite-wal'))).includes(Buffer.from(password)),false);
  assert.equal((await readFile(join(dir,'workspace.sqlite-wal'))).includes(Buffer.from(basic)),false);
});
test('collection script final scope persists set unset and secrets into the next Send',async t=>{
 const {store,service}=await setup(t),seen=[];
 const server=http.createServer((req,res)=>{seen.push(req.url);res.end('ok');});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
 const doc=await service.put({kind:'collection',data:{info:{name:'scope'},variable:[{key:'count',value:'0'},{key:'removed',value:'old'},{key:'token',value:'initial-secret',type:'secret'}],item:[{id:'write',request:{url:`http://127.0.0.1:${server.address().port}/write`},event:[{listen:'test',script:{exec:['pm.collectionVariables.set("count","1");pm.collectionVariables.set("count","2");pm.collectionVariables.unset("count");pm.collectionVariables.set("count","3");pm.collectionVariables.unset("removed");pm.collectionVariables.set("token","final-secret");']}}]},{id:'read',request:{url:`http://127.0.0.1:${server.address().port}/{{count}}/{{token}}`}}]}});
 for(const itemId of ['write','read']){const {runId}=await service.start({collectionId:doc.id,itemId,singleRequest:true});let run;for(let i=0;i<300;i++){run=await service.result({runId,includeBodies:true});if(run.status!=='running')break;await new Promise(r=>setTimeout(r,20));}assert.equal(run.status,'completed',JSON.stringify(run.errors));assert.ok(!JSON.stringify(run).includes('final-secret'));}
 assert.deepEqual(seen,['/write','/3/final-secret']);const values=(await store.get('collection',doc.id,{reveal:true})).data.variable;assert.equal(values.find(v=>v.key==='count').value,'3');assert.ok(!values.some(v=>v.key==='removed'));assert.equal(values.find(v=>v.key==='token').type,'secret');
});
