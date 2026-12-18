// Regression: ISSUE-001–007 — shared drafts, tree state, response ownership, focus, upload races, body switches and panel bounds.
// Found by /qa on 2026-10-12. Report: docs/qa-2026-10-12.md
import {test,expect,type Page} from '@playwright/test';
const errors=new WeakMap<Page,string[]>();
test.beforeEach(async({page})=>{const messages:string[]=[];errors.set(page,messages);page.on('pageerror',e=>messages.push(e.message));});
test.afterEach(async({page})=>{await page.unrouteAll({behavior:'wait'});expect(errors.get(page)).toEqual([]);});
const names=new WeakMap<Page,string>();
const tree=(page:Page)=>page.locator('.collection').filter({has:page.locator('.collection-head').getByRole('button',{name:names.get(page)!,exact:true})});
const base='http://127.0.0.1:47891',echo='http://127.0.0.1:47892';
async function api(page:Page,name:string,args:any={}){return page.evaluate(async({name,args})=>{const r=await fetch('/api/'+name,{method:'POST',headers:{'Content-Type':'application/json','X-API-Token':(window as any).__DEV_TOKEN__},body:JSON.stringify(args)});const v=await r.json();if(!r.ok)throw Error(JSON.stringify(v));return v;},{name,args});}
async function setup(page:Page){await page.goto(base);await expect(page.getByText('本地工作区',{exact:true})).toBeAttached();const name='回归-'+test.info().testId;names.set(page,name);const doc=await api(page,'api_import',{text:JSON.stringify({info:{name,schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},item:[{name:'外层',item:[{name:'内层',item:[{name:'A',request:{method:'POST',url:echo+'/a',header:[]}}]}]},{name:'B',request:{method:'GET',url:echo+'/b',header:[]}}]})});await page.getByRole('button',{name:'刷新工作区',exact:true}).click();await page.locator('.collection-head').getByRole('button',{name,exact:true}).click();await tree(page).getByLabel('展开 '+name,{exact:true}).click();return doc.document;}
const side=(page:Page,name:string)=>tree(page).getByRole('button',{name,exact:true});
const nav=(page:Page,name:string)=>page.locator('.editor-nav').getByRole('button',{name,exact:true});
const save=(page:Page)=>page.getByRole('button',{name:'保存',exact:true}).click();
const cm=(page:Page)=>page.locator('.editor-content .cm-content');
async function row(page:Page,key:string,value:string){await page.getByRole('button',{name:'＋ 添加一行',exact:true}).click();const n=await page.locator('.kv-row').count();await page.getByLabel('名称 '+n,{exact:true}).fill(key);await page.getByLabel('值 '+n,{exact:true}).fill(value);}
async function send(page:Page,path:string){await page.getByLabel('URL',{exact:true}).fill(echo+path);await page.getByRole('button',{name:'发送',exact:true}).click();await expect(page.getByText('运行完成',{exact:true})).toBeVisible({timeout:15000});}
async function actions(page:Page,name:string){await page.getByLabel('更多操作',{exact:true}).click();await page.getByRole('dialog',{name:'更多操作'}).getByRole('button',{name,exact:true}).click();}

test('collection and nested folders collapse independently and remember after reload',async({page})=>{const doc=await setup(page);const collection=side(page,doc.data.info.name);await side(page,'内层').click();await expect(side(page,'A').last()).toBeHidden();await side(page,'外层').click();await expect(tree(page).getByLabel('展开 内层').last()).toBeHidden();await collection.click();await expect(side(page,'B').last()).toBeHidden();await page.reload();await side(page,doc.data.info.name).click();await expect(side(page,'B').last()).toBeVisible();await side(page,'外层').click();await expect(side(page,'A').last()).toBeHidden();await side(page,'内层').click();await expect(side(page,'A').last()).toBeVisible();});

test('sibling requests and collection settings share one draft without overwrites',async({page})=>{const doc=await setup(page);await side(page,'A').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/edited-a');await nav(page,'请求头').click();await row(page,'X-A','kept');await side(page,'B').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/edited-b');await side(page,doc.data.info.name).click();await page.getByLabel('描述',{exact:true}).fill('collection draft kept');await save(page);await tree(page).getByLabel('展开 '+doc.data.info.name,{exact:true}).click();await side(page,'A').last().click();await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/edited-a');await nav(page,'请求头').click();await expect(page.getByLabel('值 1',{exact:true})).toHaveValue('kept');await save(page);const stored=await api(page,'api_document_get',{kind:'collection',id:doc.id});expect(stored.data.info.description).toBe('collection draft kept');expect(stored.data.item[0].item[0].item[0].request.url).toBe(echo+'/edited-a');expect(stored.data.item[1].request.url).toBe(echo+'/edited-b');await expect(page.getByRole('alert')).toHaveCount(0);});

test('editing another tab during save and repeated save preserve all changes',async({page})=>{const doc=await setup(page);await side(page,'A').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/first');let release!:()=>void,started!:()=>void;const gate=new Promise<void>(r=>release=r),observed=new Promise<void>(r=>started=r);await page.route('**/api/api_document_put',async route=>{const response=await route.fetch();started();await gate;await route.fulfill({response});});await save(page);await observed;await side(page,'B').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/during-save');release();await expect(page.getByText('已保存',{exact:true})).toBeVisible();await expect(page.getByText('未保存',{exact:true})).toBeVisible();await page.unroute('**/api/api_document_put');await page.getByRole('button',{name:'保存',exact:true}).dblclick();await expect(page.getByText('未保存',{exact:true})).toHaveCount(0);const stored=await api(page,'api_document_get',{kind:'collection',id:doc.id});expect(stored.data.item[0].item[0].item[0].request.url).toBe(echo+'/first');expect(stored.data.item[1].request.url).toBe(echo+'/during-save');await expect(page.getByRole('alert')).toHaveCount(0);});

test('request parameters headers auth body and both scripts survive tab and theme switches',async({page})=>{await setup(page);await side(page,'A').last().click();await nav(page,'参数').click();await row(page,'tag','one');await row(page,'tag','two');await nav(page,'请求头').click();await row(page,'X-Duplicate','one');await row(page,'X-Duplicate','two');await nav(page,'认证').click();await page.getByLabel('认证方式').selectOption('bearer');await page.getByLabel('Token',{exact:true}).fill('qa-token');await nav(page,'请求体').click();await page.getByLabel('请求体类型').selectOption('json');await cm(page).fill('{"message":"keep body"}');await nav(page,'脚本').click();await page.getByRole('button',{name:'请求前',exact:true}).click();await cm(page).fill('pm.variables.set("qa", "kept"); console.log("before-kept");');await page.getByRole('button',{name:'响应后',exact:true}).click();await cm(page).fill('pm.test("qa assertion",()=>pm.expect(pm.response.json().body).to.include("keep body")); console.log("after-kept"); pm.test("auth reaches server",()=>pm.expect(pm.response.json().headers.authorization).to.equal("Bearer qa-token"));');await side(page,'B').last().click();await side(page,'A').last().click();await page.getByLabel('切换主题').click();await nav(page,'请求体').click();await expect(cm(page)).toContainText('keep body');await page.getByRole('button',{name:'发送',exact:true}).click();await expect(page.getByText('运行完成',{exact:true})).toBeVisible({timeout:15000});await expect(page.getByTestId('response-body')).toContainText('/a?tag=one&tag=two');await expect(page.getByTestId('response-body')).toContainText('Bearer qa-token');await expect(page.getByTestId('response-body')).toContainText('one, two');await page.locator('.response-tools').getByRole('button',{name:/断言/}).click();await expect(page.getByText('qa assertion',{exact:true})).toBeVisible();await expect(page.getByText('通过',{exact:true})).toHaveCount(2);await page.locator('.response-tools').getByRole('button',{name:'日志',exact:true}).click();await expect(page.locator('.logs')).toContainText('before-kept');await expect(page.locator('.logs')).toContainText('after-kept');});

test('each request keeps its own response when switching tabs',async({page})=>{await setup(page);await side(page,'A').last().click();await send(page,'/response-a');await side(page,'B').last().click();await expect(page.getByTestId('response-body')).toHaveCount(0);await send(page,'/response-b');await expect(page.getByTestId('response-body')).toContainText('/response-b');await side(page,'A').last().click();await expect(page.getByTestId('response-body')).toContainText('/response-a');await expect(page.getByTestId('response-body')).not.toContainText('/response-b');});

test('all request body modes execute and persist after revisiting editors',async({page})=>{await setup(page);await side(page,'A').last().click();await nav(page,'请求体').click();for(const [mode,body] of [['json','{"qa":true}'],['text','plain qa'],['xml','<qa>kept</qa>']]){await page.getByLabel('请求体类型').selectOption(mode);await cm(page).fill(body);await nav(page,'请求头').click();await nav(page,'请求体').click();await expect(cm(page)).toContainText(body);await send(page,'/body-'+mode);await expect(page.getByTestId('response-body')).toContainText(body.includes('"')?'qa':body);}
for(const mode of ['urlencoded','formdata']){await page.getByLabel('请求体类型').selectOption(mode);await row(page,'qa-key','qa-value');await send(page,'/body-'+mode);await expect(page.getByTestId('response-body')).toContainText('qa-value');}
await page.getByLabel('类型 1',{exact:true}).selectOption('file');await page.getByLabel('上传文件 1',{exact:true}).setInputFiles({name:'qa.txt',mimeType:'text/plain',buffer:Buffer.from('uploaded multipart')});await expect(page.locator('.file-picker').filter({hasText:'qa.txt'})).toBeVisible();await send(page,'/body-multipart-file');await expect(page.getByTestId('response-body')).toContainText('uploaded multipart');await page.getByLabel('请求体类型').selectOption('file');await page.getByLabel('二进制文件').setInputFiles({name:'qa.bin',mimeType:'application/octet-stream',buffer:Buffer.from('binary qa')});await expect(page.locator('.file-picker')).toContainText('qa.bin');await send(page,'/body-file');await expect(page.getByTestId('response-body')).toContainText('binary qa');await page.getByLabel('请求体类型').selectOption('none');await send(page,'/body-none');await expect(page.getByTestId('response-body')).toContainText('"body": ""');});

test('all authentication modes send correct headers or query and inherit collection auth',async({page})=>{const doc=await setup(page);await nav(page,'认证').click();await page.getByLabel('认证方式').selectOption('bearer');await page.getByLabel('Token',{exact:true}).fill('inherited-qa');await side(page,'A').last().click();await send(page,'/auth-inherit');await expect(page.getByTestId('response-body')).toContainText('Bearer inherited-qa');await nav(page,'认证').click();await page.getByLabel('认证方式').selectOption('basic');await page.getByLabel('用户名',{exact:true}).fill('qa-user');await page.getByLabel('密码',{exact:true}).fill('qa-pass');await send(page,'/auth-basic');await expect(page.getByTestId('response-body')).toContainText('Basic '+Buffer.from('qa-user:qa-pass').toString('base64'));await page.getByLabel('认证方式').selectOption('apikey');await page.getByLabel('参数名',{exact:true}).fill('qa-key');await page.getByLabel('参数值',{exact:true}).fill('qa-value');await page.getByLabel('添加位置',{exact:true}).selectOption('query');await send(page,'/auth-key');await expect(page.getByTestId('response-body')).toContainText('qa-key=qa-value');await page.getByLabel('认证方式').selectOption('noauth');await send(page,'/auth-none');await expect(page.getByTestId('response-body')).not.toContainText('authorization');await side(page,doc.data.info.name).click();await expect(page.getByText('未保存',{exact:true})).toHaveCount(0);});

test('folder copy move delete removes descendant tabs without breaking sibling edits',async({page})=>{const doc=await setup(page);await side(page,'A').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/keep-through-tree');await side(page,'内层').last().click();await actions(page,'复制请求或文件夹');await expect(side(page,'内层 副本').last()).toBeVisible();await side(page,'B').last().click();await actions(page,'移动或排序');await page.getByLabel('目标文件夹',{exact:true}).selectOption({label:'外层 / 内层'});await page.getByRole('button',{name:'确认移动',exact:true}).click();await side(page,'外层').last().click();await actions(page,'删除');await page.getByRole('dialog',{name:'确认操作'}).getByRole('button',{name:'确认',exact:true}).click();await expect(page.getByRole('button',{name:'关闭 A',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'关闭 B',exact:true})).toHaveCount(0);await side(page,doc.data.info.name).click();await expect(page.getByLabel('名称',{exact:true})).toHaveValue(doc.data.info.name);await expect(page.getByRole('alert')).toHaveCount(0);});

test('conflict reload is explicit and applies consistently to related tabs',async({page})=>{const doc=await setup(page);await side(page,'A').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/local-a');await side(page,'B').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/local-b');const remote=await api(page,'api_document_get',{kind:'collection',id:doc.id});remote.data.item[1].request.url=echo+'/remote-b';await api(page,'api_document_put',{kind:remote.kind,id:remote.id,revision:remote.revision,data:remote.data});await save(page);await expect(page.getByRole('alert')).toContainText('CONFLICT');await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/local-b');await page.locator('.message').getByRole('button',{name:'重新加载当前内容',exact:true}).click();await page.getByRole('dialog',{name:'确认操作'}).getByRole('button',{name:'保留内容',exact:true}).click();await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/local-b');await page.locator('.message').getByRole('button',{name:'重新加载当前内容',exact:true}).click();await page.getByRole('dialog',{name:'确认操作'}).getByRole('button',{name:'确认',exact:true}).click();await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/remote-b');await side(page,'A').last().click();await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/a');await expect(page.getByText('未保存',{exact:true})).toHaveCount(0);});

test('modal keyboard focus and save cannot reach underlying dirty request',async({page})=>{const doc=await setup(page);await side(page,'A').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/unsaved-modal');await page.getByRole('button',{name:'设置',exact:true}).click();const dialog=page.getByRole('dialog',{name:'请求设置'});await page.keyboard.press(process.platform==='darwin'?'Meta+s':'Control+s');const stored=await api(page,'api_document_get',{kind:'collection',id:doc.id});expect(stored.data.item[0].item[0].item[0].request.url).toBe(echo+'/a');for(let i=0;i<16;i++){await page.keyboard.press('Tab');expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);}await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await page.getByLabel('更多操作').click();await page.getByRole('button',{name:'删除',exact:true}).click();await page.keyboard.press('Escape');await expect(page.getByRole('dialog',{name:'确认操作'})).toHaveCount(0);await expect(page.getByRole('dialog',{name:'更多操作'})).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/unsaved-modal');});

for(const size of [{width:1440,height:1000},{width:1024,height:700},{width:820,height:600},{width:620,height:700}])test(`editors and modals remain reachable at ${size.width}x${size.height}`,async({page})=>{await page.setViewportSize(size);await setup(page);await side(page,'A').last().click();for(const theme of ['light','dark']){if(await page.locator('html').getAttribute('data-theme')!==theme)await page.getByLabel('切换主题').click();for(const name of ['参数','认证','请求头','请求体','脚本']){await nav(page,name).click();await expect(page.getByLabel('URL',{exact:true})).toBeInViewport();await expect(page.getByRole('button',{name:'发送',exact:true})).toBeInViewport();const overlapping=await page.locator('.url-bar,.editor-nav').evaluateAll(nodes=>nodes.flatMap(root=>Array.from(root.querySelectorAll('button,input,select')).map(el=>{const r=el.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !hit||!el.contains(hit)?el.getAttribute('aria-label')||el.textContent:undefined;}).filter(Boolean)));expect(overlapping).toEqual([]);}await page.getByRole('button',{name:'设置',exact:true}).click();const dialog=page.getByRole('dialog',{name:'请求设置'});for(const name of ['常规','代理','证书','高级 JSON']){await dialog.getByRole('tab',{name,exact:true}).click();await expect(dialog.getByRole('button',{name:'保存设置',exact:true})).toBeInViewport();}await page.keyboard.press('Escape');await page.getByRole('button',{name:'导入',exact:true}).click();await expect(page.getByLabel('导入内容')).toBeInViewport();await page.keyboard.press('Escape');}expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);if(size.width===1440)await page.screenshot({path:'docs/qa-regression-desktop.png'});if(size.width===620)await page.screenshot({path:'docs/qa-regression-narrow.png'});});

test('collection runner JSON CSV and report history response panels work',async({page})=>{const doc=await setup(page);for(const format of ['json','csv']){await page.getByRole('button',{name:'运行集合',exact:true}).click();const dialog=page.getByRole('dialog',{name:'运行集合'});await dialog.getByLabel('迭代次数',{exact:true}).fill('1');await dialog.locator('select').selectOption(format);await dialog.locator('textarea').fill(format==='json'?'[{"qa":"row"}]':'qa\nrow');await dialog.getByRole('button',{name:'开始运行',exact:true}).click();await expect(page.getByText('运行完成',{exact:true})).toBeVisible({timeout:15000});await expect(page.getByLabel('选择响应')).toBeVisible();for(const name of ['正文','响应头','Cookie','断言','日志','变量变化'])await page.locator('.response-tools').getByRole('button',{name:name==='断言'?/断言/:name,exact:name!=='断言'}).click();const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出报告',exact:true}).click();expect((await download).suggestedFilename()).toBe('run-report.json');await side(page,doc.data.info.name).click();}await page.getByRole('button',{name:'历史',exact:true}).click();await page.locator('.history-row').first().click();await expect(page.getByText('运行完成',{exact:true})).toBeVisible();});

test('closing a dirty tab keeps sibling draft and last-tab discard is confirmed',async({page})=>{const doc=await setup(page);await side(page,'A').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/draft-close');await page.getByRole('button',{name:'关闭 A',exact:true}).click();await page.getByRole('dialog',{name:'确认操作'}).getByRole('button',{name:'保留内容',exact:true}).click();await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/draft-close');await page.getByRole('button',{name:'关闭 A',exact:true}).click();await page.getByRole('dialog',{name:'确认操作'}).getByRole('button',{name:'确认',exact:true}).click();await side(page,'A').last().click();await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/draft-close');await save(page);await expect(page.getByText('未保存',{exact:true})).toHaveCount(0);await page.getByRole('button',{name:'关闭 A',exact:true}).click();await page.getByRole('button',{name:'关闭 '+doc.data.info.name,exact:true}).click();await expect(page.getByRole('button',{name:'关闭 '+doc.data.info.name,exact:true})).toHaveCount(0);});

test('Postman and curl exports and response downloads contain current saved content',async({page})=>{await setup(page);await side(page,'A').last().click();await send(page,'/download-proof');for(const [action,ext] of [['导出 Postman 文件','.json'],['导出 cURL','.curl']]){const download=page.waitForEvent('download');await actions(page,action);const file=await download;const path=await file.path();expect(path).toBeTruthy();const fs=await import('node:fs/promises');const content=await fs.readFile(path!,'utf8');expect(content).toContain('/download-proof');if(ext==='.json')expect(JSON.parse(content).item).toBeTruthy();await page.keyboard.press('Escape');}await page.getByLabel('搜索响应').fill('download-proof');await expect(page.locator('mark')).toHaveCount(1);await page.locator('.body-toolbar').getByRole('button',{name:'原始',exact:true}).click();const download=page.waitForEvent('download');await page.getByRole('button',{name:'保存响应',exact:true}).click();expect((await download).suggestedFilename()).toBe('response.bin');});

test('resizing both panels leaves request and response controls clickable',async({page})=>{await setup(page);await side(page,'A').last().click();await send(page,'/resize-proof');for(const width of [1440,820,620]){await page.setViewportSize({width,height:700});const handle=await page.getByRole('separator',{name:'调整侧栏宽度'}).boundingBox();await page.mouse.move(handle!.x+2,handle!.y+30);await page.mouse.down();await page.mouse.move(480,handle!.y+30);await page.mouse.up();for(const ratio of [.25,.75]){const box=await page.locator('.panes').boundingBox(),split=await page.getByRole('separator',{name:'调整请求与响应高度'}).boundingBox();await page.mouse.move(split!.x+40,split!.y+2);await page.mouse.down();await page.mouse.move(split!.x+40,box!.y+box!.height*ratio);await page.mouse.up();await nav(page,'认证').click();await page.getByLabel('认证方式').selectOption('noauth');await expect(page.getByRole('button',{name:'发送',exact:true})).toBeInViewport();for(const name of ['正文','响应头','Cookie','断言','日志','变量变化'])await page.locator('.response-tools').getByRole('button',{name:name==='断言'?/断言/:name,exact:name!=='断言'}).click();}}});

test('running with a long interval can be cancelled from the UI',async({page})=>{await setup(page);await page.getByRole('button',{name:'运行集合',exact:true}).click();const dialog=page.getByRole('dialog',{name:'运行集合'});await dialog.getByLabel('请求间隔（毫秒）',{exact:true}).fill('10000');await dialog.getByRole('button',{name:'开始运行',exact:true}).click();await page.locator('.response-heading').getByRole('button',{name:'取消',exact:true}).click();await expect(page.getByText('已取消',{exact:true})).toBeVisible({timeout:10000});await expect(page.getByText('请求执行中',{exact:true})).toHaveCount(0);});

test('upload completion preserves edits made while the file is being sent',async({page})=>{await setup(page);await side(page,'A').last().click();await nav(page,'请求体').click();await page.getByLabel('请求体类型').selectOption('formdata');await row(page,'before-upload','');await page.getByLabel('类型 1',{exact:true}).selectOption('file');let release!:()=>void,started!:()=>void;const gate=new Promise<void>(r=>release=r),observed=new Promise<void>(r=>started=r);await page.route('**/api/api_file_upload',async route=>{const response=await route.fetch();started();await gate;await route.fulfill({response});});await page.getByLabel('上传文件 1',{exact:true}).setInputFiles({name:'delayed.txt',mimeType:'text/plain',buffer:Buffer.from('delayed upload')});await observed;await page.getByLabel('名称 1',{exact:true}).fill('edited-during-upload');release();await expect(page.locator('.file-picker')).toContainText('delayed.txt');await expect(page.getByLabel('名称 1',{exact:true})).toHaveValue('edited-during-upload');await send(page,'/delayed-upload');await expect(page.getByTestId('response-body')).toContainText('edited-during-upload');});

test('changing body formats does not silently erase typed bodies or form rows',async({page})=>{await setup(page);await side(page,'A').last().click();await nav(page,'请求体').click();await page.getByLabel('请求体类型').selectOption('json');await cm(page).fill('{"keep":"body draft"}');for(const mode of ['text','xml','json']){await page.getByLabel('请求体类型').selectOption(mode);await expect(cm(page)).toContainText('body draft');}await page.getByLabel('请求体类型').selectOption('formdata');await row(page,'keep-form','kept-value');await page.getByLabel('请求体类型').selectOption('none');await page.getByLabel('请求体类型').selectOption('json');await expect(cm(page)).toContainText('body draft');await page.getByLabel('请求体类型').selectOption('formdata');await expect(page.getByLabel('值 1',{exact:true})).toHaveValue('kept-value');await save(page);await page.reload();await side(page,'A').last().click();await nav(page,'请求体').click();await expect(page.getByLabel('值 1',{exact:true})).toHaveValue('kept-value');await page.getByLabel('请求体类型').selectOption('json');await expect(cm(page)).toContainText('body draft');});

test('login script stores environment token and next request uses it after reopening',async({page})=>{const doc=await setup(page);await page.getByRole('button',{name:'导入',exact:true}).click();await page.getByLabel('导入内容').fill(JSON.stringify({name:'登录环境-'+doc.id,values:[{key:'token',value:''}]}));await page.getByRole('button',{name:'确认导入',exact:true}).click();await side(page,'A').last().click();await nav(page,'请求体').click();await page.getByLabel('请求体类型').selectOption('json');await cm(page).fill('{"token":"qa-login-token"}');await nav(page,'脚本').click();await page.getByRole('button',{name:'响应后',exact:true}).click();await cm(page).fill('pm.environment.set("token", JSON.parse(pm.response.json().body).token); pm.test("login ok",()=>pm.response.to.have.status(200));');await send(page,'/login');await side(page,'B').last().click();await nav(page,'认证').click();await page.getByLabel('认证方式').selectOption('bearer');await page.getByLabel('Token',{exact:true}).fill('{{token}}');await nav(page,'脚本').click();await page.getByRole('button',{name:'响应后',exact:true}).click();await cm(page).fill('pm.test("token carried",()=>pm.expect(pm.response.json().headers.authorization).to.equal("Bearer qa-login-token"));');await send(page,'/secure');await page.locator('.response-tools').getByRole('button',{name:/断言/}).click();await expect(page.getByText('token carried',{exact:true})).toBeVisible();await expect(page.getByText('通过',{exact:true})).toBeVisible();await page.reload();await side(page,'B').last().click();await send(page,'/secure-after-reload');await page.locator('.response-tools').getByRole('button',{name:/断言/}).click();await expect(page.getByText('通过',{exact:true})).toBeVisible();});

test('invalid import shows an error without replacing drafts and history of deleted collections opens',async({page})=>{const doc=await setup(page);await side(page,'A').last().click();await send(page,'/history-proof');await page.getByLabel('URL',{exact:true}).fill(echo+'/unsaved-import');await page.getByRole('button',{name:'导入',exact:true}).click();await page.getByLabel('导入内容').fill('{broken json');await page.getByRole('button',{name:'确认导入',exact:true}).click();await expect(page.locator('.modal-error')).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/unsaved-import');const stored=await api(page,'api_document_get',{kind:'collection',id:doc.id});await api(page,'api_document_delete',{kind:'collection',id:doc.id,revision:stored.revision});await page.getByLabel('刷新工作区').click();await page.getByRole('button',{name:'历史',exact:true}).click();await page.locator('.history-row').first().click();await expect(page.getByRole('dialog',{name:'历史运行结果'})).toContainText('/history-proof');await page.keyboard.press('Escape');});

test('upload finishing after tab switches updates only its original row',async({page})=>{await setup(page);await side(page,'A').last().click();await nav(page,'请求体').click();await page.getByLabel('请求体类型').selectOption('formdata');await row(page,'upload-key','');await page.getByLabel('类型 1',{exact:true}).selectOption('file');let release!:()=>void,started!:()=>void;const gate=new Promise<void>(r=>release=r),observed=new Promise<void>(r=>started=r);await page.route('**/api/api_file_upload',async route=>{const response=await route.fetch();started();await gate;await route.fulfill({response});});await page.getByLabel('上传文件 1',{exact:true}).setInputFiles({name:'switch.txt',mimeType:'text/plain',buffer:Buffer.from('switch upload')});await observed;await side(page,'B').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/keep-b-upload');await side(page,'A').last().click();await nav(page,'请求体').click();await page.getByLabel('名称 1',{exact:true}).fill('keep-row-name');release();await expect(page.locator('.file-picker')).toContainText('switch.txt');await expect(page.getByLabel('名称 1',{exact:true})).toHaveValue('keep-row-name');await side(page,'B').last().click();await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/keep-b-upload');});

test('URL variables stay colored while editing scrolling and switching themes',async({page})=>{
  await setup(page);await side(page,'A').last().click();
  const input=page.getByLabel('URL',{exact:true}),mirror=page.locator('.url-input-highlight'),variables=mirror.locator('.url-variable');
  const value='{{eurekaDomain}}/eureka/apps?name={{服务名}}&literal=<script>';
  await input.fill(value);await expect(input).toHaveValue(value);
  await expect(variables).toHaveText(['{{eurekaDomain}}','{{服务名}}']);
  await expect(mirror).toHaveText(value);await expect(page.locator('.url-input script')).toHaveCount(0);
  for(const theme of ['light','dark']){
    const colors=await variables.first().evaluate(el=>({variable:getComputedStyle(el).color,plain:getComputedStyle(el.parentElement!).color}));
    expect(colors.variable).not.toBe(colors.plain);
    if(theme==='light')await page.getByLabel('切换主题').click();
  }
  await page.setViewportSize({width:620,height:700});
  await input.fill('{{host}}/'+('long-path/'.repeat(25))+'{{last}}');await input.press('End');await input.press('ArrowLeft');
  await expect.poll(()=>input.evaluate(el=>(el as HTMLInputElement).scrollLeft)).toBeGreaterThan(0);
  await expect.poll(async()=>{const scroll=await input.evaluate(el=>(el as HTMLInputElement).scrollLeft);return mirror.locator(':scope > span').evaluate((el,left)=>el.style.transform===`translateX(${-left}px)`,scroll);}).toBe(true);
  await input.press('Home');await input.press('X');await expect(input).toHaveValue(/^X\{\{host\}\}/);
  await input.fill('{{incomplete');await expect(variables).toHaveCount(0);await expect(mirror).toHaveText('{{incomplete');
});

test('JSON responses have typed syntax colors while raw search and non-JSON remain intact',async({page})=>{
  await setup(page);await side(page,'A').last().click();
  let body=JSON.stringify({message:'你好 "JSON" <script>',count:42,enabled:true,missing:null,nested:{items:[false,1.5]}});
  await page.route('**/api/api_run_live_result',async route=>{const response=await route.fetch(),result=await response.json();for(const item of result.responses||[])item.body=body;await route.fulfill({response,json:result});});
  await send(page,'/syntax-colors');
  const output=page.getByTestId('response-body');
  await expect(output).toHaveText(JSON.stringify(JSON.parse(body),null,2));
  await expect(output.locator('.tok-propertyName').first()).toHaveText('"message"');
  await expect(output.locator('.tok-string').first()).toContainText('你好');
  await expect(output.locator('.tok-number').first()).toHaveText('42');
  await expect(output.locator('.tok-bool').first()).toHaveText('true');
  await expect(output.locator('.tok-keyword').first()).toHaveText('null');
  await expect(output.locator('script')).toHaveCount(0);
  for(const theme of ['light','dark']){
    const colors=await output.evaluate(el=>['.tok-propertyName','.tok-string','.tok-number','.tok-bool'].map(selector=>getComputedStyle(el.querySelector(selector)!).color));
    expect(new Set(colors).size).toBe(4);
    await page.screenshot({path:`/tmp/api-client-syntax-${theme}.png`});
    if(theme==='light')await page.getByLabel('切换主题').click();
  }
  const search=page.getByLabel('搜索响应');await search.fill('"count": 42');await expect(output.locator('mark')).toHaveText('"count": 42');
  await expect(output).toHaveText(JSON.stringify(JSON.parse(body),null,2));
  await search.fill('');await page.locator('.body-toolbar').getByRole('button',{name:'原始',exact:true}).click();
  await expect(output).toHaveText(body);await expect(output.locator('[class^=tok-]')).toHaveCount(0);
  await page.locator('.body-toolbar').getByRole('button',{name:'格式化',exact:true}).click();
  await search.fill('true');
  body=JSON.stringify({items:Array.from({length:5000},()=>true)});await send(page,'/many-search-matches');
  await expect(output).toContainText('"items"');
  await expect(search).toHaveValue('true');
  await expect(page.getByText('5000 处',{exact:true})).toBeVisible();
  await expect(output.locator('.cm-response-current-match')).toHaveText('true');
  expect(await output.locator('.cm-response-match').count()).toBeLessThan(500);
  await search.fill('');
  body='<html>plain response & {{literal}}</html>';await send(page,'/plain-response');await expect(output).toHaveText(body);await expect(output.locator('span')).toHaveCount(0);
});

test('response toolbar stays fixed while long bodies scroll in both themes and narrow panels',async({page})=>{
  await setup(page);await side(page,'A').last().click();
  const body=JSON.stringify({items:Array.from({length:200},(_,index)=>({index,name:'长响应第 '+index+' 行'}))});
  await page.route('**/api/api_run_live_result',async route=>{const response=await route.fetch(),result=await response.json();for(const item of result.responses||[])item.body=body;await route.fulfill({response,json:result});});
  await send(page,'/long-response');
  const output=page.getByTestId('response-body'),toolbar=page.locator('.body-toolbar');
  for(const width of [1440,620]){
    await page.setViewportSize({width,height:850});
    for(const theme of ['light','dark']){
      const before=await toolbar.boundingBox();await output.hover({position:{x:20,y:20}});await page.mouse.wheel(0,800);
      await expect.poll(()=>output.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
      const after=await toolbar.boundingBox();expect(after!.y).toBeCloseTo(before!.y,1);
      await page.screenshot({path:`/tmp/api-fixed-toolbar-${width}-${theme}.png`});
      expect(await page.locator('.response-content').evaluate(el=>el.scrollTop)).toBe(0);
      await page.getByLabel('搜索响应').fill('长响应第 199 行');await expect(output.locator('mark')).toHaveCount(1);
      const download=page.waitForEvent('download');await toolbar.getByRole('button',{name:'保存响应',exact:true}).click();expect((await download).suggestedFilename()).toBe('response.bin');
      await toolbar.getByRole('button',{name:'原始',exact:true}).click();await expect(output).toHaveText(body);
      await toolbar.getByRole('button',{name:'格式化',exact:true}).click();await expect(output).toContainText('长响应第 199 行');
      await page.getByLabel('搜索响应').fill('');await page.getByLabel('切换主题').click();
    }
  }
});

test('URL variable colors reflect selected environment and hover shows resolved masked or missing values',async({page})=>{
 await setup(page);
 const env=await api(page,'api_document_put',{kind:'environment',revision:0,data:{name:'变量提示环境',values:[{key:'present',value:'https://dev.example'},{key:'empty',value:''},{key:'disabled',value:'ignored',disabled:true},{key:'masked',value:'test-value-must-not-show'}]}});
 await page.route('**/api/api_workspace_state',async route=>{const response=await route.fetch(),state=await response.json();for(const e of state.environments)if(e.id===env.id)e.data.values.find((v:any)=>v.key==='masked').sensitive=true;await route.fulfill({response,json:state});});
 await page.getByLabel('刷新工作区').click();await side(page,'A').last().click();await page.getByRole('button',{name:'选择环境'}).click();await page.getByRole('option',{name:/变量提示环境/}).click();
 const input=page.getByLabel('URL',{exact:true});await input.fill('{{present}}/{{missing}}/{{empty}}/{{disabled}}/{{masked}}');
 const vars=page.locator('.url-variable');await expect(vars.filter({hasText:'{{present}}'})).toHaveClass(/is-resolved/);await expect(vars.filter({hasText:'{{missing}}'})).toHaveClass(/is-unresolved/);await expect(vars.filter({hasText:'{{empty}}'})).toHaveClass(/is-resolved/);await expect(vars.filter({hasText:'{{disabled}}'})).toHaveClass(/is-unresolved/);
 await input.press('Home');
 for(const [key,value]of [['present','https://dev.example'],['missing','未设置'],['empty','空字符串'],['masked','••••••••']]){
  const box=await vars.filter({hasText:'{{'+key+'}}'}).boundingBox();await page.mouse.move(box!.x+4,box!.y+box!.height/2);await expect(page.getByRole('tooltip')).toContainText(value);await expect(page.getByRole('tooltip')).not.toContainText('test-value-must-not-show');
 }
 await input.focus();await input.press('Home');await input.press('ArrowRight');await expect(page.getByRole('tooltip')).toContainText('https://dev.example');await input.press('Escape');await expect(page.getByRole('tooltip')).toHaveCount(0);
 await page.getByRole('button',{name:'选择环境'}).click();await page.getByRole('option',{name:/无环境/}).click();await expect(vars.filter({hasText:'{{present}}'})).toHaveClass(/is-unresolved/);
});

test('variable tooltips refresh saved changes even when clean environment and collection tabs stay open',async({page})=>{
 await setup(page);const env=await api(page,'api_document_put',{kind:'environment',revision:0,data:{name:'脚本更新环境',values:[{key:'present',value:'old-value'}]}});await page.getByLabel('刷新工作区').click();
 await page.getByRole('button',{name:'选择环境'}).click();await page.getByRole('option',{name:/脚本更新环境/}).click();await page.getByRole('button',{name:'选择环境'}).click();await page.getByRole('button',{name:'编辑环境 脚本更新环境',exact:true}).click();
 await side(page,'A').last().click();await nav(page,'脚本').click();await page.getByRole('button',{name:'请求前',exact:true}).click();await cm(page).fill('pm.environment.set("present","new-value");pm.environment.set("created","created-value");');await send(page,'/updated-variables');
 await expect.poll(async()=>{const state=await api(page,'api_workspace_state');return state.environments.find((e:any)=>e.id===env.id).data.values.find((v:any)=>v.key==='created')?.value;}).toBe('created-value');
 const workspace=await api(page,'api_workspace_state'),collection=workspace.collections.find((c:any)=>c.data.info.name===names.get(page));await api(page,'api_document_put',{kind:'collection',id:collection.id,revision:collection.revision,data:{...collection.data,info:{...collection.data.info,name:collection.data.info.name+'更新'},variable:[{key:'freshCollection',value:'collection-after'}]}});await page.getByLabel('刷新工作区').click();await expect(page.locator('.collection-head').getByRole('button',{name:collection.data.info.name+'更新',exact:true})).toBeVisible();
 const input=page.getByLabel('URL',{exact:true});await input.fill('{{present}}/{{created}}/{{freshCollection}}');await expect(page.locator('.url-variable.is-resolved')).toHaveCount(3);await input.press('Home');await input.press('ArrowRight');await expect(page.getByRole('tooltip')).toContainText('new-value');
});


test('workspace refresh removes externally deleted clean request tabs while preserving dirty drafts',async({page})=>{
 const doc=await setup(page);await side(page,'A').last().click();
 await api(page,'api_item_edit',{collectionId:doc.id,revision:doc.revision,operation:'delete',itemId:doc.data.item[0].item[0].item[0].id});await page.getByLabel('刷新工作区').click();
 await expect(page.getByRole('button',{name:'关闭 A',exact:true})).toHaveCount(0);await nav(page,'概览').click();await expect(page.getByLabel('名称',{exact:true})).toHaveValue(doc.data.info.name);
 await side(page,'B').last().click();await page.getByLabel('URL',{exact:true}).fill(echo+'/keep-deleted-draft');const fresh=await api(page,'api_document_get',{kind:'collection',id:doc.id});await api(page,'api_item_edit',{collectionId:doc.id,revision:fresh.revision,operation:'delete',itemId:fresh.data.item[1].id});await page.getByLabel('刷新工作区').click();
 await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/keep-deleted-draft');await expect(page.getByText('未保存',{exact:true})).toBeVisible();
});

test('a delayed start cannot attach the live result to a reopened request tab',async({page})=>{
  await setup(page);
  await side(page,'A').last().click();
  let release!:()=>void,started!:()=>void;
  const gate=new Promise<void>(resolve=>release=resolve),ready=new Promise<void>(resolve=>started=resolve);
  let polls=0;
  page.on('request',r=>{if(r.url().endsWith('/api/api_run_live_result'))polls++;});
  await page.route('**/api/api_run_start',async route=>{
    const response=await route.fetch();
    started();
    await gate;
    await route.fulfill({response});
  });
  const send=page.getByRole('button',{name:'发送',exact:true});
  await send.click();
  await ready;
  try {
    await page.getByRole('button',{name:'关闭 A',exact:true}).click();
    await side(page,'A').last().click();
    await side(page,'B').click();
  } finally {release();}
  await expect(send).toBeEnabled();
  await expect(page.getByLabel('URL',{exact:true})).toHaveValue(echo+'/b');
  await side(page,'A').last().click();
  await expect(page.getByTestId('response-body')).toHaveCount(0);
  expect(polls).toBe(0);
});

test('request draft and live response survive pane expansion and popups',async({page})=>{
 const doc=await setup(page);
 await side(page,'A').last().click();
 await send(page,'/pane-layout-response');
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const request=page.locator('.request-pane'),response=page.locator('.response-pane');
 const requestHeight=(await request.boundingBox())!.height,responseHeight=(await response.boundingBox())!.height;
 const search=page.getByLabel('搜索响应',{exact:true});
 await search.fill('pane-layout-response');

 await nav(page,'请求体').click();
 await page.getByLabel('请求体类型').selectOption('json');
 await cm(page).fill('{"draft":"inline"}');
 const editor=await cm(page).elementHandle();
 const editorHeight=(await request.locator('.code-editor').boundingBox())!.height;
 await button('展开请求区').click();
 await expect(response).toBeHidden();
 await expect.poll(async()=>(await request.boundingBox())?.height||0).toBeGreaterThan(requestHeight);
 await expect.poll(async()=>(await request.locator('.code-editor').boundingBox())?.height||0).toBeGreaterThan(editorHeight);
 await expect(cm(page)).toContainText('{"draft":"inline"}');

 await button('弹窗查看请求').click();
 const requestDialog=page.getByRole('dialog',{name:'请求区',exact:true});
 const popupEditor=requestDialog.locator('.cm-content');
 expect(await popupEditor.evaluate((node,previous)=>node===previous,editor)).toBe(true);
 await expect(popupEditor).toContainText('{"draft":"inline"}');
 await expect(requestDialog.getByRole('button',{name:'发送',exact:true})).toBeInViewport();
 await expect(requestDialog.getByRole('button',{name:'关闭弹窗',exact:true})).toBeFocused();
 await requestDialog.getByRole('button',{name:'更多操作',exact:true}).click();
 await page.keyboard.press('Escape');
 await expect(requestDialog).toBeVisible();
 await popupEditor.fill('{"draft":"edited in popup"}');
 await popupEditor.dispatchEvent('keydown',{key:'Escape',isComposing:true});
 await expect(requestDialog).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(requestDialog).toBeHidden();
 await expect(response).toBeHidden();
 await expect(button('弹窗查看请求')).toBeFocused();
 await expect(cm(page)).toContainText('{"draft":"edited in popup"}');

 await nav(page,'脚本').click();
 await button('响应后').click();
 await cm(page).fill('pm.test("pane script survives",()=>{});');
 await button('弹窗查看请求').click();
 await expect(requestDialog.getByTestId('script-editor')).toContainText('pane script survives');
 await requestDialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();
 await expect(requestDialog).toBeHidden();
 await button('恢复分屏').click();
 await expect(response).toBeVisible();
 await expect(search).toHaveValue('pane-layout-response');

 await button('展开响应区').click();
 await expect(request).toBeHidden();
 await expect.poll(async()=>(await response.boundingBox())?.height||0).toBeGreaterThan(responseHeight);
 await button('弹窗查看响应').click();
 const responseDialog=page.getByRole('dialog',{name:'响应区',exact:true});
 const popupSearch=responseDialog.getByLabel('搜索响应',{exact:true});
 await expect(responseDialog.getByTestId('response-body')).toContainText('/pane-layout-response');
 await expect(popupSearch).toBeInViewport();
 await expect(popupSearch).toHaveValue('pane-layout-response');
 await popupSearch.fill('layout-response');
 await expect(responseDialog.locator('mark')).toHaveText('layout-response');
 await responseDialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();
 await expect(responseDialog).toBeHidden();
 await expect(request).toBeHidden();
 await expect(search).toHaveValue('layout-response');

 await button('查看请求').click();
 await expect(response).toBeHidden();
 await expect(button('恢复分屏')).toBeFocused();
 await button('恢复分屏').click();
 await expect(request).toBeVisible();
 await expect(page.getByTestId('script-editor')).toContainText('pane script survives');
 await nav(page,'请求体').click();
 await expect(cm(page)).toContainText('{"draft":"edited in popup"}');
 await expect(page.getByText('未保存',{exact:true})).toBeVisible();
 const stored=await api(page,'api_document_get',{kind:'collection',id:doc.id});
 expect(stored.data.item[0].item[0].item[0].request.body).toBeUndefined();
});

test('narrow top toolbar stays on one row with a usable environment popup',async({page})=>{
 await page.setViewportSize({width:620,height:700});
 await setup(page);
 const name='一个较长的环境名称用于验证顶部工具栏一行展示';
 await api(page,'api_document_put',{kind:'environment',revision:0,data:{name,values:[{key:'toolbar_probe',value:'toolbar-popup-value'}]}});
 await page.getByRole('button',{name:'刷新工作区',exact:true}).click();
 const header=page.locator('.app-header');
 const choose=header.getByRole('button',{name:'选择环境',exact:true});
 await choose.click();
 await page.getByRole('option',{name:new RegExp(name)}).click();
 await expect(header.getByRole('button',{name:'编辑当前环境',exact:true})).toBeVisible();
 const controls=header.locator('.brand,.sidebar-toggle,.environment-trigger,.environment-variables-button,.environment-quick-edit,.header-actions button');
 await expect(controls).toHaveCount(7);
 const measurements=await controls.evaluateAll(elements=>elements.map(element=>{
  const {left,right,top,bottom}=element.getBoundingClientRect();
  const middle=(top+bottom)/2;
  return {left,right,middle,hit:element.contains(document.elementFromPoint((left+right)/2,middle))};
 }));
 const centers=measurements.map(control=>control.middle);
 expect(Math.max(...centers)-Math.min(...centers)).toBeLessThan(4);
 expect(measurements.every(control=>control.hit&&control.left>=0&&control.right<=620)).toBe(true);
 const byPosition=measurements.sort((a,b)=>a.left-b.left);
 expect(byPosition.every((control,i)=>i===0||control.left>=byPosition[i-1].right-1)).toBe(true);

 await header.getByRole('button',{name:'查看环境变量',exact:true}).click();
 const popup=page.getByRole('dialog',{name:'变量预览',exact:true});
 await expect(popup).toBeVisible();
 await expect(popup.getByText('toolbar-popup-value',{exact:true})).toBeInViewport();
 const popupBounds=(await popup.boundingBox())!;
 expect(popupBounds.x).toBeGreaterThanOrEqual(0);
 expect(popupBounds.x+popupBounds.width).toBeLessThanOrEqual(620);
 await page.keyboard.press('Escape');
 await expect(popup).toBeHidden();
 await choose.click();
 await page.getByRole('option',{name:/^无环境/}).click();
});
