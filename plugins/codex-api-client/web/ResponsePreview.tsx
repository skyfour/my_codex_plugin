import {useEffect,useMemo,useState} from 'react';
import {ResponseBody,type ResponseSearch} from './HighlightedText';
// Static allowlist excludes navigation, executable elements, SVG and remote resource attributes.
function staticHTML(source:string){
 const doc=new DOMParser().parseFromString(source,'text/html');
 const allowed=new Set('HTML HEAD BODY TITLE STYLE DIV SPAN P BR HR H1 H2 H3 H4 H5 H6 TABLE THEAD TBODY TFOOT TR TH TD UL OL LI PRE CODE STRONG EM B I U S BLOCKQUOTE SECTION ARTICLE HEADER FOOTER MAIN FIGURE FIGCAPTION IMG'.split(' '));
 for(const el of Array.from(doc.querySelectorAll('*'))){if(!allowed.has(el.tagName)){el.remove();continue;}for(const attr of Array.from(el.attributes)){if(['style','class','title','colspan','rowspan','alt','width','height'].includes(attr.name))continue;if(attr.name==='src'&&el.tagName==='IMG'&&/^data:image\/(png|jpeg|gif|webp);base64,/i.test(attr.value))continue;el.removeAttribute(attr.name);}}
 return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"></head><body>${doc.head.innerHTML}${doc.body.innerHTML}</body></html>`;
}
function formatResponse(body:string,mime:string){
  if(mime.includes('json')||mime==='text/plain'){
    try {return {shown:JSON.stringify(JSON.parse(body),null,2),isJSON:true};} catch {}
  }
  if(mime.includes('xml')){
    const xml=new DOMParser().parseFromString(body,'application/xml');
    if(!xml.querySelector('parsererror'))return {
      shown:new XMLSerializer().serializeToString(xml).replace(/></g,'>\n<'),
      isJSON:false
    };
  }
  return {shown:body,isJSON:false};
}

function responseBlob(body:string,base64:string|undefined,mime:string){
  if(base64){
    try {
      const decoded=atob(base64),bytes=new Uint8Array(decoded.length);
      for(let i=0;i<decoded.length;i++)bytes[i]=decoded.charCodeAt(i);
      return new Blob([bytes],{type:mime});
    } catch {}
  }
  return new Blob([body],{type:mime});
}

export function ResponsePreview({response,onCopy}:{response:any,onCopy:(value:string)=>void}){
  const [mode,setMode]=useState('格式化'),[query,setQuery]=useState('');
  const [selection,setSelection]=useState<{offsets:number[],index:number}>();
  const body:string=response?.body||'',base64:string|undefined=response?.bodyBase64;
  const mime:string=response?.mime||(response?.headers||[]).find((h:any)=>h.key?.toLowerCase()==='content-type')?.value?.split(';')[0]?.trim().toLowerCase()||'text/plain';
  const formatted=mode==='格式化';
  const {shown,isJSON}=useMemo(()=>formatted?formatResponse(body,mime):{shown:body,isJSON:false},[formatted,body,mime]);
  const offsets=useMemo(()=>{
    const matches:number[]=[];
    if(query){
      for(let from=shown.indexOf(query);from>=0;from=shown.indexOf(query,from+query.length)){
        matches.push(from);
      }
    }
    return matches;
  },[shown,query]);
  const search=useMemo<ResponseSearch>(()=>({
    offsets,length:query.length,index:selection?.offsets===offsets?selection.index:0
  }),[offsets,query.length,selection]);

  const visual=mode==='可视化',preview=mode==='预览';
  const html=visual?response?.visualizer??null:preview&&mime==='text/html'?body:null;
  const isPDF=mime==='application/pdf';
  const isRaster=/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(mime);
  const svg=preview&&mime==='image/svg+xml',pdf=preview&&isPDF,raster=preview&&isRaster;
  const oversizedHTML=html!==null&&html.length>1024*1024;
  const srcdoc=useMemo(()=>html!==null&&!oversizedHTML?staticHTML(html):undefined,[html,oversizedHTML]);
  const needsPreviewUrl=isPDF||isRaster;
  const [url,setUrl]=useState('');
  useEffect(()=>{
    if(!needsPreviewUrl)return;
    const objectUrl=URL.createObjectURL(responseBlob(body,base64,mime));
    setUrl(objectUrl);
    return ()=>URL.revokeObjectURL(objectUrl);
  },[needsPreviewUrl,body,base64,mime]);

  const canNavigate=offsets.length>0&&html===null&&!raster&&!pdf&&!svg;
  function jump(direction:number){
    if(canNavigate)setSelection({offsets,index:(search.index+direction+offsets.length)%offsets.length});
  }
  function save(){
    const downloadUrl=URL.createObjectURL(responseBlob(body,base64,mime));
    const link=document.createElement('a');
    link.href=downloadUrl;
    link.download='response.bin';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(downloadUrl),1000);
  }

  return <>
    <div className="body-toolbar">
      <div className="segmented">
        {['格式化','原始','预览',...(response?.visualizer?['可视化']:[])].map(label=>
          <button key={label} className={mode===label?'active':''} onClick={()=>setMode(label)}>{label}</button>)}
      </div>
      <input aria-label="搜索响应" placeholder="搜索响应…" value={query}
        onChange={event=>{setSelection(undefined);setQuery(event.target.value);}}
        onKeyDown={event=>{
          if(event.key==='Enter'&&!event.nativeEvent.isComposing&&canNavigate){
            event.preventDefault();
            jump(event.shiftKey?-1:1);
          }
        }}/>
      {query&&<>
        <small aria-live="polite"><span>{offsets.length} 处</span>{canNavigate&&' · '+(search.index+1)+'/'+offsets.length}</small>
        <div className="segmented">
          <button aria-label="上一处匹配" title="上一处匹配（Shift+Enter）" disabled={!canNavigate} onClick={()=>jump(-1)}>↑</button>
          <button aria-label="下一处匹配" title="下一处匹配（Enter）" disabled={!canNavigate} onClick={()=>jump(1)}>↓</button>
        </div>
      </>}
      {response?.bodyRedacted&&<small title="重新发送请求可查看原始响应">正文已脱敏</small>}
      <button title="复制当前正文，可能含敏感信息" onClick={()=>onCopy(body)}>复制</button>
      <button title="保存当前响应，可能含敏感信息" onClick={save}>保存响应</button>
    </div>
    {oversizedHTML?<p>HTML 预览超过 1 MiB，请查看原始正文或下载。</p>:
      srcdoc!==undefined?<><p className="panel-caption">静态隔离预览：脚本、导航和外部网络已禁用。</p><iframe title={visual?'Visualizer 预览':'HTML 预览'} sandbox="" referrerPolicy="no-referrer" srcDoc={srcdoc}/></>:
      raster?(url?<img className="response-image" alt="响应图片" src={url}/>:null):
      pdf?<><p>宿主可能不支持 PDF 嵌入；可下载后在本地打开。</p><a href={url||undefined} download="response.pdf">下载 PDF</a><iframe title="PDF 预览" sandbox="" src={url||undefined}/></>:
      svg?<p>SVG 包含活动内容，请使用「保存响应」下载查看。</p>:
      <ResponseBody value={shown} search={search} isJSON={isJSON}/>}
  </>;
}
