import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
async function api(page:any,name:string,args:any={}){return page.evaluate(async({name,args}:any)=>{const r=await fetch('/api/'+name,{method:'POST',headers:{'Content-Type':'application/json','X-API-Token':(window as any).__DEV_TOKEN__},body:JSON.stringify(args)});const v=await r.json();if(!r.ok)throw Error(JSON.stringify(v));return v;},{name,args});}
test('Cookie domain filtering and attribute editing remain app-only and masked',async({page})=>{await page.goto('http://127.0.0.1:47891');let state=await api(page,'api_workspace_state');await api(page,'api_document_put',{kind:'cookies',revision:state.cookies?.revision||0,data:{cookies:[{domain:'preview.test',path:'/',key:'sid',value:'synthetic-cookie'},{domain:'other.test',path:'/',key:'other',value:'other-secret'}]}});await page.reload();await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('button',{name:/Cookie/}).click();await page.getByLabel('Cookie 域筛选').fill('preview');await expect(page.getByRole('button',{name:'other.test',exact:true})).toHaveCount(0);await page.getByRole('button',{name:'preview.test',exact:true}).click();await expect(page.getByLabel('Cookie value 1')).toHaveValue('synthetic-cookie');await page.getByLabel('Cookie path 1').fill('/app');await page.getByLabel('Cookie secure 1',{exact:true}).check();await page.getByLabel('Cookie httpOnly 1',{exact:true}).check();await page.getByLabel('Cookie SameSite 1').selectOption('strict');await page.getByRole('button',{name:'保存 Cookie',exact:true}).click();state=await api(page,'api_workspace_state');expect(JSON.stringify(state.cookies)).not.toContain('synthetic-cookie');expect(state.cookies.data.cookies.find((c:any)=>c.domain==='preview.test').path).toBe('/app');});
test('HTML and visualizer static frames block host token, fetch and navigation',async({page})=>{await page.goto('http://127.0.0.1:47891');const sentinel='http://127.0.0.1:47892/sentinel-preview';let attempts=0;page.on('request',r=>{if(r.url().includes('sentinel-preview'))attempts++;});const payload=`<meta http-equiv="refresh" content="0;url=${sentinel}"><script>try{document.body.dataset.stolen=parent.__DEV_TOKEN__}catch{};fetch('${sentinel}');location.href='${sentinel}'</script><img src="${sentinel}"><a href="${sentinel}">link</a><h1>Safe preview</h1>`;const doc=await api(page,'api_document_put',{kind:'collection',revision:0,data:{info:{name:'Preview isolation'},item:[{id:'preview-request',name:'Preview request',request:{url:'http://127.0.0.1:47892/echo',method:'GET'},event:[{listen:'test',script:{exec:[`pm.visualizer.set(${JSON.stringify(payload)});`]}}]}]}});await page.reload();await page.getByRole('button',{name:'Preview isolation',exact:true}).click();await page.getByLabel('展开 Preview isolation',{exact:true}).click();await page.getByRole('button',{name:'Preview request',exact:true}).click();await page.getByRole('button',{name:'发送',exact:true}).click();await expect(page.getByText('200 OK',{exact:true})).toBeVisible();await page.getByRole('button',{name:'可视化',exact:true}).click();const frame=page.frameLocator('iframe[title="Visualizer 预览"]');await expect(frame.locator('h1')).toHaveText('Safe preview');await expect(page.locator('iframe[title="Visualizer 预览"]')).toHaveAttribute('sandbox','');expect(await frame.locator('body').getAttribute('data-stolen')).toBeNull();await page.waitForTimeout(250);expect(attempts).toBe(0);const opaque=await frame.locator('body').evaluate(()=>{try{return (parent as any).__DEV_TOKEN__||'accessible';}catch{return 'blocked';}});expect(opaque).toBe('blocked');await page.getByRole('button',{name:'原始',exact:true}).click();await expect(page.getByTestId('response-body')).toContainText('/echo');await expect(page.getByRole('button',{name:'保存响应'})).toBeVisible();});
test('live response, copy and save retain the original body while report and history mask it', async ({page}) => {
  const secret='synthetic-preview-value';
  const name='Live response privacy';
  await page.goto('http://127.0.0.1:47891');
  const doc=await api(page,'api_document_put',{
    kind:'collection',revision:0,data:{
      info:{name},
      variable:[{key:'previewValue',value:secret,type:'secret'}],
      item:[{name:'Echo preview value',request:{
        method:'GET',url:'http://127.0.0.1:47892/echo',
        header:[{key:'X-Preview',value:'{{previewValue}}'}],
      }}],
    },
  });
  try {
    await page.reload();
    const button=(label:string)=>page.getByRole('button',{name:label,exact:true});
    const download=async(label:string)=>{
      const pending=page.waitForEvent('download');
      await button(label).click();
      return readFile((await (await pending).path())!,'utf8');
    };
    await button('Echo preview value').click();
    await button('发送').click();
    const output=page.getByTestId('response-body');
    await expect(output).toContainText(secret,{timeout:15000});
    await page.getByLabel('搜索响应').fill(secret);
    await expect(page.locator('.body-toolbar')).toContainText('1 处');
    await page.getByLabel('搜索响应').clear();
    await page.evaluate(()=>{
      Object.defineProperty(navigator.clipboard,'writeText',{
        value:async(text:string)=>{document.documentElement.dataset.copiedResponse=text;},
      });
    });
    await page.locator('.body-toolbar').getByRole('button',{name:'复制',exact:true}).click();
    const saved=await download('保存响应');
    expect(JSON.parse(saved).headers['x-preview']).toBe(secret);
    await expect(page.locator('html')).toHaveAttribute('data-copied-response',saved);
    await button('原始').click();
    await expect(output).toHaveText(saved);

    const report=await download('导出报告');
    expect(report).not.toContain(secret);
    const [response]=JSON.parse(report).responses;
    expect(response.body).toContain('••••••••');
    expect(Buffer.from(response.bodyBase64,'base64').toString()).not.toContain(secret);
    await expect(output).toHaveText(saved);
    await page.getByLabel('搜索响应').fill(secret);
    await button('历史').click();
    await page.locator('.history-row').filter({hasText:name}).click();
    await expect(page.getByLabel('搜索响应')).toHaveValue('');
    await expect(page.getByText('正文已脱敏',{exact:true})).toBeVisible();
    await expect(output).toContainText('••••••••');
    await expect(output).not.toContainText(secret);
  } finally {
    const current=await api(page,'api_document_get',{kind:'collection',id:doc.id});
    await api(page,'api_document_delete',{kind:'collection',id:doc.id,revision:current.revision});
  }
});

test('copies the response through the browser when clipboard write permission is denied', async ({page}) => {
  const responseBody='plain preview\r\nsecond line';
  await page.goto('http://127.0.0.1:47891');
  await api(page, 'api_document_put', {
    kind: 'collection',
    revision: 0,
    data: {
      info: {name: 'Clipboard fallback'},
      item: [{
        id: 'clipboard-response',
        name: 'Clipboard response',
        request: {method: 'GET', url: 'http://127.0.0.1:47892/preview/text'},
      }],
    },
  });
  await page.route('**/api/api_run_live_result', async route=>{
    const response=await route.fetch(),result=await response.json();
    for(const item of result.responses||[])item.body=responseBody;
    await route.fulfill({response,json:result});
  });
  await page.reload();
  await page.getByRole('button', {name: 'Clipboard fallback', exact: true}).click();
  await page.getByLabel('展开 Clipboard fallback', {exact: true}).click();
  await page.getByRole('button', {name: 'Clipboard response', exact: true}).click();
  await page.getByRole('button', {name: '发送', exact: true}).click();
  await expect(page.getByTestId('response-body')).toHaveText('plain preview second line');

  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async () => { throw new DOMException('Write permission denied.', 'NotAllowedError'); },
    });
    document.addEventListener('copy', event => {
      document.documentElement.dataset.copiedResponse = JSON.stringify(event.clipboardData?.getData('text/plain'));
      event.clipboardData?.clearData();
      event.preventDefault();
    });
  });

  const copy = page.getByRole('button', {name: '复制', exact: true});
  await copy.click();
  await expect(page.getByRole('status')).toContainText('已复制响应');
  await expect(page.locator('html')).toHaveAttribute('data-copied-response', JSON.stringify(responseBody));

  await page.evaluate(() => { document.execCommand = () => false; });
  await copy.click();
  const dialog = page.getByRole('dialog', {name: '手动复制响应'});
  const text = dialog.getByRole('textbox', {name: '完整响应正文'});
  await expect(dialog).toBeVisible();
  await expect(text).toBeFocused();
  await expect(text).toHaveValue('plain preview\nsecond line');
  expect(await text.evaluate((field:HTMLTextAreaElement)=>field.value.slice(field.selectionStart,field.selectionEnd)))
    .toBe('plain preview\nsecond line');
  await expect(page.getByRole('status')).toHaveCount(0);
  await text.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(copy).toBeFocused();
});

test('Content-Type selects XML text raster HTML PDF and SVG download previews',async({page})=>{await page.goto('http://127.0.0.1:47891');await api(page,'api_document_put',{kind:'collection',revision:0,data:{info:{name:'Content type previews'},item:['xml','text','image','html','pdf','svg'].map(type=>({id:'type-'+type,name:'Type '+type,request:{method:'GET',url:'http://127.0.0.1:47892/preview/'+type}}))}});await page.reload();await page.getByRole('button',{name:'Content type previews',exact:true}).click();await page.getByLabel('展开 Content type previews',{exact:true}).click();for(const type of ['xml','text','image','html','pdf','svg']){await page.getByRole('button',{name:'Type '+type,exact:true}).click();await page.getByRole('button',{name:'发送',exact:true}).click();await expect(page.getByText('200 OK',{exact:true})).toBeVisible();await page.getByRole('button',{name:'预览',exact:true}).click();if(type==='image'){await expect(page.getByAltText('响应图片')).toBeVisible();await expect.poll(()=>page.getByAltText('响应图片').evaluate((el:HTMLImageElement)=>el.naturalWidth)).toBe(1);}else if(type==='html')await expect(page.frameLocator('iframe[title="HTML 预览"]').locator('h1')).toHaveText('HTML response');else if(type==='pdf')await expect(page.getByRole('link',{name:'下载 PDF',exact:true})).toBeVisible();else if(type==='svg')await expect(page.getByText('SVG 包含活动内容',{exact:false})).toBeVisible();else await expect(page.getByTestId('response-body')).toContainText(type==='xml'?'xml preview':'plain preview');await page.getByRole('button',{name:'原始',exact:true}).click();await expect(page.getByTestId('response-body')).toBeVisible();if(type==='text'){await page.getByLabel('搜索响应').fill('preview');await expect(page.getByText('1 处',{exact:true})).toBeVisible();await page.getByLabel('搜索响应').clear();}const download=page.waitForEvent('download');await page.getByRole('button',{name:'保存响应',exact:true}).click();expect((await download).suggestedFilename()).toBe('response.bin');}});

test('searches and jumps between distant matches in a large formatted response', async ({page}) => {
  const records = Array.from({length: 350}, (_, index) => ({
    id: index,
    label: index === 24 ? 'jump-marker-first' : index === 327 ? 'jump-marker-last' : 'ordinary record',
    ...Object.fromEntries(Array.from({length: 15}, (_, column) => [
      'field' + column,
      'value for record ' + index + ', field ' + column,
    ])),
  }));
  const body = JSON.stringify({records});
  const bodyBase64 = Buffer.from(body).toString('base64');

  await page.goto('http://127.0.0.1:47891');
  await api(page, 'api_document_put', {
    kind: 'collection',
    revision: 0,
    data: {
      info: {name: 'Search navigation'},
      item: [{
        id: 'large-search-response',
        name: 'Large search response',
        request: {method: 'GET', url: 'http://127.0.0.1:47892/echo'},
      }],
    },
  });
  await page.route('**/api/api_run_live_result', async route => {
    const response = await route.fetch();
    const result = await response.json();
    for (const item of result.responses || []) {
      item.body = body;
      item.bodyBase64 = bodyBase64;
    }
    await route.fulfill({response, json: result});
  });
  await page.reload();
  await page.getByRole('button', {name: 'Search navigation', exact: true}).click();
  await page.getByLabel('展开 Search navigation', {exact: true}).click();
  await page.getByRole('button', {name: 'Large search response', exact: true}).click();
  await page.getByRole('button', {name: '发送', exact: true}).click();
  await expect(page.getByText('200 OK', {exact: true})).toBeVisible();

  const toolbar = page.locator('.body-toolbar');
  const search = toolbar.getByLabel('搜索响应');
  const output = page.getByTestId('response-body');
  const activeMatch = (marker: string) => output.locator('.cm-line')
    .filter({hasText: marker}).locator('.cm-response-current-match');
  const first = activeMatch('jump-marker-first');
  const last = activeMatch('jump-marker-last');

  await search.fill('jump-marker-');
  await expect(toolbar.getByText(/(^|[^0-9])2 处/)).toBeVisible();
  await expect(first).toHaveText('jump-marker-');
  await expect(first).toBeInViewport({ratio: 1});
  await expect(search).toBeFocused();

  await search.press('Shift+Enter');
  await expect(last).toBeInViewport({ratio: 1});
  await expect(search).toBeFocused();
  await search.press('Enter');
  await expect(first).toBeInViewport({ratio: 1});

  await toolbar.getByRole('button', {name: '下一处匹配'}).click();
  await expect(last).toBeInViewport({ratio: 1});
  await toolbar.getByRole('button', {name: '上一处匹配'}).click();
  await expect(first).toBeInViewport({ratio: 1});

  await search.fill('jump-marker-last');
  await expect(toolbar.getByText(/(^|[^0-9])1 处/)).toBeVisible();
  await expect(last).toHaveText('jump-marker-last');
  await expect(last).toBeInViewport({ratio: 1});
  await search.clear();
  await expect(output.locator('.cm-response-current-match')).toHaveCount(0);
  await expect(search).toBeFocused();
});
