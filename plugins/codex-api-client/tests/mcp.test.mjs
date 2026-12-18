import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('plugin starts over stdio, exposes app and document tools, returns real persisted revisions', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'api-mcp-'));
  const serverPath=fileURLToPath(new URL('../src/server.mjs',import.meta.url));
  const transport=new StdioClientTransport({command:process.execPath,args:['--experimental-sqlite',serverPath],env:{PATH:process.env.PATH,HOME:process.env.HOME,CODEX_API_CLIENT_DATA_DIR:dir},stderr:'pipe'});
  const client=new Client({name:'acceptance',version:'1.0.0'});
  t.after(async()=>{await client.close();await rm(dir,{recursive:true,force:true});});
  await client.connect(transport);
  const tools=await client.listTools();
  const appUri=tools.tools.find(t=>t.name==='api_client_open')?._meta?.ui?.resourceUri;
  assert.equal(typeof appUri,'string');
  const listed=await client.listResources();
  assert.deepEqual(listed.resources.find(resource=>resource.uri===appUri)?._meta?.ui?.permissions,{clipboardWrite:{}});
  assert.ok(tools.tools.some(t=>t.name==='api_run_start'));
  assert.equal(tools.tools.find(t=>t.name==='api_run_draft')?.annotations?.openWorldHint,true);
  for(const name of ['api_backup_start','api_backup_chunk','api_backup_finish','api_backup_cancel','api_oauth_start','api_oauth_poll','api_oauth_cancel','api_oauth_refresh','api_import_interactive','api_run_draft','api_run_live_result'])assert.deepEqual(tools.tools.find(t=>t.name===name)?._meta?.ui?.visibility,['app']);
  const created=await client.callTool({name:'api_document_put',arguments:{kind:'environment',id:'dev',revision:0,data:{name:'Dev',values:[{key:'baseUrl',value:'http://localhost'}]}}});
  assert.equal(created.isError,undefined);
  assert.equal(created.structuredContent.revision,1);
  const conflict=await client.callTool({name:'api_document_put',arguments:{kind:'environment',id:'dev',revision:0,data:{name:'Stale',values:[]}}});
  assert.equal(conflict.isError,true);
  assert.match(conflict.content[0].text,/CONFLICT/);
  const result=await client.callTool({name:'api_client_open',arguments:{}});
  assert.equal(result.structuredContent.environments[0].data.name,'Dev');

  const token='fixture-preview-token';
  const fixture=createServer((req,res)=>res.end(req.headers.authorization));
  await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve));
  t.after(()=>{fixture.closeAllConnections();fixture.close();});
  const previewKey=randomUUID();
  const draft=await client.callTool({name:'api_run_draft',arguments:{previewKey,item:{name:'Echo',request:{
    url:'http://127.0.0.1:'+fixture.address().port,header:[{key:'Authorization',value:'Bearer '+token}]
  }}}});
  const {runId}=draft.structuredContent;
  let live;
  for(let i=0;i<100;i++){
    live=await client.callTool({name:'api_run_live_result',arguments:{runId,previewKey}});
    if(live.structuredContent.status!=='running')break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.deepEqual(live.content,[]);
  assert.equal(live.structuredContent.responses[0].body,'Bearer '+token);
  const report=await client.callTool({name:'api_run_result',arguments:{runId,includeBodies:true}});
  assert.equal(report.structuredContent.responses[0].bodyRedacted,true);
  assert.ok(!JSON.stringify(report).includes(token));
});
