import {test,expect,type Page} from '@playwright/test';
async function api(page:Page,name:string,args:any={}){return page.evaluate(async({name,args})=>{const r=await fetch('/api/'+name,{method:'POST',headers:{'Content-Type':'application/json','X-API-Token':(window as any).__DEV_TOKEN__},body:JSON.stringify(args)});const v=await r.json();if(!r.ok)throw Error(JSON.stringify(v));return v;},{name,args});}
test('GraphQL edits persist unknown fields, explicit introspection supplies real field completion and send uses runner',async({page})=>{
 await page.goto('http://127.0.0.1:47891');let introspections=0;
 page.on('request',r=>{if(r.url().includes('/api/api_graphql_introspect'))introspections++;});
 const name='GraphQL-'+test.info().testId;
 const {document:doc}=await api(page,'api_import',{text:JSON.stringify({info:{name},variable:[{key:'schemaCollision',value:'hello',type:'secret'}],'x-unknown':{preserve:true},item:[{id:'graphql',name:'GraphQL',request:{method:'POST',url:'http://127.0.0.1:47892/graphql','x-request':42,body:{mode:'graphql',graphql:{query:'query Saved { hello }',variables:'{}',operationName:'Saved','x-query':3},'x-body':true}}}]})});
 await page.getByLabel('刷新工作区').click();const tree=page.locator('.collection').filter({has:page.locator('.collection-head').getByRole('button',{name,exact:true})});await tree.getByRole('button',{name:'GraphQL',exact:true}).click();await page.getByRole('button',{name:'请求体',exact:true}).click();
 await expect(page.getByLabel('请求体类型')).toHaveValue('graphql');await expect(page.getByTestId('graphql-query')).toContainText('query Saved');expect(introspections).toBe(0);
 const start=page.waitForResponse(r=>r.url().endsWith('/api/api_graphql_introspect'));
 await page.getByLabel('GraphQL operationName').fill('Edited');await page.getByRole('button',{name:'发送 Schema introspection',exact:true}).click();await expect(page.getByLabel('GraphQL schema',{exact:true})).toContainText('hello');expect(introspections).toBe(1);
 const {runId}=await (await start).json();
 const history=await api(page,'api_run_result',{runId,includeBodies:true});
 expect(history.responses[0].bodyRedacted).toBe(true);
 expect(history.responses[0].body).not.toContain('hello');
 const query=page.getByTestId('graphql-query').locator('.cm-content');await query.fill('query Edited { he');await query.press('Control+Space');await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('hello');await page.locator('.cm-tooltip-autocomplete [role=option]').filter({hasText:'hello'}).click();await expect(query).toContainText('hello');await query.press('End');await query.press('Control+End');await query.press(' ');await query.press('}');
 await page.getByTestId('graphql-variables').locator('.cm-content').fill('{"name":"local"}');await page.getByRole('button',{name:'保存',exact:true}).click();
 const saved=await api(page,'api_document_get',{kind:'collection',id:doc.id});expect(saved.data['x-unknown']).toEqual({preserve:true});expect(saved.data.item[0].request['x-request']).toBe(42);expect(saved.data.item[0].request.body['x-body']).toBe(true);expect(saved.data.item[0].request.body.graphql['x-query']).toBe(3);expect(saved.data.item[0].request.body.graphql.operationName).toBe('Edited');
 await page.getByRole('button',{name:'发送',exact:true}).click();await expect(page.getByText('运行完成',{exact:true})).toBeVisible({timeout:15000});await expect(page.getByTestId('response-body')).toContainText('Edited');
 await tree.locator('.collection-head').getByRole('button',{name,exact:true}).click();await expect(page.getByLabel('集合兼容模式')).toHaveValue('strict');await page.getByLabel('集合兼容模式').selectOption('extended');await page.getByRole('button',{name:'保存',exact:true}).click();expect((await api(page,'api_document_get',{kind:'collection',id:doc.id})).data['x-codex-api-client'].compatibilityMode).toBe('extended');
});
test('OpenAPI YAML preview gives requests, server, warning and blocks remote refs before import',async({page})=>{
 await page.goto('http://127.0.0.1:47891');await page.getByRole('button',{name:'导入',exact:true}).click();const text='openapi: 3.0.3\ninfo: {title: UI OpenAPI, version: "1"}\nservers: [{url: "http://127.0.0.1:47892"}]\npaths:\n  /pets:\n    get:\n      responses:\n        "200": {description: ok}\n';
 await page.getByLabel('导入内容').fill(text);await expect(page.getByLabel('导入预览')).toContainText('1 个请求');await expect(page.getByLabel('导入预览')).toContainText('127.0.0.1');await expect(page.getByLabel('导入预览')).toContainText('OpenAPI/Swagger');
 await page.getByLabel('导入内容').fill(text+'components:\n  schemas:\n    Pet: {$ref: "https://example.test/private"}\n');await expect(page.getByRole('status')).toContainText('REF');
 await page.getByLabel('导入内容').fill(text);await expect(page.getByLabel('导入预览')).toContainText('1 个请求');await page.getByRole('button',{name:'确认导入',exact:true}).click();await expect(page.getByText('已导入',{exact:true})).toBeVisible();const state=await api(page,'api_workspace_state');expect(state.collections.some((c:any)=>c.data.info.name==='UI OpenAPI')).toBeTruthy();
});
test('URL tooltip follows strict and extended folder precedence',async({page})=>{
 await page.goto('http://127.0.0.1:47891');const name='tooltip-'+test.info().testId;
 const env=await api(page,'api_document_put',{kind:'environment',revision:0,data:{name,values:[{key:'host',value:'environment.test'}]}});
 const doc=await api(page,'api_document_put',{kind:'collection',revision:0,data:{info:{name},'x-codex-api-client':{compatibilityMode:'strict'},item:[{id:'folder',name:'folder',variable:[{key:'host',value:'folder.test'}],item:[{id:'request',name:'tooltip request',request:{url:'http://{{host}}'}}]}]}});
 await page.getByLabel('刷新工作区').click();await page.getByRole('button',{name:'选择环境'}).click();await page.getByRole('option',{name:new RegExp(name)}).click();
 const tree=page.locator('.collection').filter({has:page.locator('.collection-head').getByRole('button',{name,exact:true})});await tree.getByRole('button',{name:'tooltip request',exact:true}).click();
 const url=page.getByLabel('URL',{exact:true});await url.focus();await url.evaluate((el:HTMLInputElement)=>{el.setSelectionRange(10,10);el.dispatchEvent(new KeyboardEvent('keyup',{key:'ArrowLeft',bubbles:true}));});await expect(page.getByRole('tooltip')).toContainText('environment.test');await expect(page.getByRole('tooltip')).not.toContainText('folder.test');
 doc.data['x-codex-api-client'].compatibilityMode='extended';await api(page,'api_document_put',{kind:doc.kind,id:doc.id,revision:doc.revision,data:doc.data});await page.getByLabel('刷新工作区').click();await url.focus();await url.evaluate((el:HTMLInputElement)=>{el.setSelectionRange(10,10);el.dispatchEvent(new KeyboardEvent('keyup',{key:'ArrowLeft',bubbles:true}));});await expect(page.getByRole('tooltip')).toContainText('folder.test');
});
