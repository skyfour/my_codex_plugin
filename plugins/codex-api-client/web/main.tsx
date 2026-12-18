import {CookieManager} from './CookieManager';
import {ResponsePreview} from './ResponsePreview';
import {ProtocolClient} from './ProtocolClient';
import {OAuthPanel} from './OAuthPanel';
import {RequestNetwork} from './RequestNetwork';
import {GraphqlEditor} from './GraphqlEditor';
import {WorkspaceBackup} from './WorkspaceBackup';
import React,{useEffect,useRef,useState} from 'react';
import {TreeMenu,TreeIcon} from './TreeMenu';
import {createRoot} from 'react-dom/client';
import {call,download} from './bridge';
import {CodeEditor} from './Editor';
import {UrlInput} from './HighlightedText';
import {ImportPreview} from './ImportPreview';
import {SettingsPanel} from './SettingsPanel';
import {BrandIcon} from './BrandIcon';
import {EnvironmentPicker} from './EnvironmentPicker';
import {AuthEditor,Rows,Modal,useDialogFocus,type Row} from './components';
import {findItem,moveItem,compatibilityMode} from '../src/collections.mjs';
import './style.css';

type Doc={kind:string,id:string,revision:number,data:any};
type Tab={key:string,instance?:string,doc:Doc,itemId?:string,dirty:boolean,temporary?:boolean};
type DropPosition='before'|'after'|'inside';
type TreeChange='tree'|'request-drag'|'request-save';
type Pane='request'|'response';
const requestDragType='application/x-codex-api-request';
const blockingDialog='[role=dialog]:not(.pane-popup, [inert] *)';
type State={collections:Doc[],environments:Doc[],globals:Doc|null,settings:Doc|null,cookies:Doc|null,history:any[],defaults:any};
const empty:State={collections:[],environments:[],globals:null,settings:null,cookies:null,history:[],defaults:{}};
const uid=()=>crypto.randomUUID();
const stringify=(v:any)=>JSON.stringify(v,null,2);
const clone=<T,>(v:T):T=>structuredClone(v);
const rawUrl=(r:any):string=>typeof r.url==='string'?r.url:r.url?.raw||`${r.url?.protocol||'https'}://${[].concat(r.url?.host||[]).join('.')}/${[].concat(r.url?.path||[]).join('/')}`;
const nodeOf=(tab:Tab|undefined):any=>!tab?null:tab.itemId?findItem(tab.doc.data,tab.itemId)?.item:tab.doc.data;
const titleOf=(tab:Tab)=>nodeOf(tab)?.name||nodeOf(tab)?.info?.name||(tab.doc.kind==='globals'?'全局变量':'未命名');

const historyRun=(runId:string)=>call('api_run_result',{runId,includeBodies:true});
const pendingRun=(id:string,previewKey:string)=>({id,previewKey,live:true,status:'running',responses:[],assertions:[],logs:[],errors:[]});
async function pollRun(runId:string,previewKey?:string){
  if(!previewKey)return historyRun(runId);
  const run=await call('api_run_live_result',{runId,previewKey});
  return {...run,live:true,previewKey:run.status==='running'?previewKey:undefined};
}
async function exportReport(runId:string){
  // Only the stored copy is shareable, even while the tab shows the original.
  await download('run-report.json',stringify(await historyRun(runId)));
}

async function copyResponseText(text:string){
  try {
    if(navigator.clipboard?.writeText){
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // The embedded host may decline the asynchronous clipboard request.
  }

  const active=document.activeElement;
  const field=document.createElement('textarea');
  field.value=text;
  field.readOnly=true;
  field.tabIndex=-1;
  field.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
  field.addEventListener('copy',event=>{
    if(event.clipboardData){
      event.clipboardData.setData('text/plain',text);
      event.preventDefault();
    }
  },{once:true});
  document.body.append(field);
  try {
    field.focus({preventScroll:true});
    field.select();
    if(document.execCommand?.('copy'))return true;
  } catch {
    // Both browser copy paths may be unavailable.
  } finally {
    field.remove();
    if(active instanceof HTMLElement&&active.isConnected)active.focus({preventScroll:true});
  }
  return false;
}

function App(){
  const [state,setState]=useState<State>(empty),[tabs,setTabs]=useState<Tab[]>([]),[active,setActive]=useState('');
  const [collectionSearch,setCollectionSearch]=useState(''),[sidebarOpen,setSidebarOpen]=useState(true);
  const collectionSearchInput=useRef<HTMLInputElement>(null),editorViews=useRef(new Map<string,string>()),scriptViews=useRef(new Map<string,string>()),startLock=useRef(false);
  const [section,setSection]=useState('collections'),[editorTab,setEditorTab]=useState('参数'),[scriptStage,setScriptStage]=useState('prerequest');
  const [theme,setTheme]=useState('light'),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [manualCopyBody,setManualCopyBody]=useState('');
  const [environment,setEnvironment]=useState(''),[busy,setBusy]=useState(false),[results,setResults]=useState<Record<string,any>>({}),[responseTab,setResponseTab]=useState('正文'),[responseIndex,setResponseIndex]=useState(0);
  const [modal,setModal]=useState(''),[importText,setImportText]=useState(''),[importFiles,setImportFiles]=useState<Record<string,string>>({}),[importWarnings,setImportWarnings]=useState<string[]>([]),[confirm,setConfirm]=useState<{text:string,action:()=>void}|null>(null);
  const [transferBusy,setTransferBusy]=useState(false),[importDone,setImportDone]=useState(false);
  const transferLock=useRef(false);
  useEffect(()=>{setImportDone(false);setImportWarnings([]);},[importText,modal]);
  const [runOptions,setRunOptions]=useState({iterations:1,delay:0,stopOnFailure:false}),[dataText,setDataText]=useState(''),[dataFormat,setDataFormat]=useState('json');
  const [settingsRevision,setSettingsRevision]=useState(0);
  const [settingsText,setSettingsText]=useState(''),[moveTarget,setMoveTarget]=useState(''),[movePosition,setMovePosition]=useState(0);
  const [draftDestination,setDraftDestination]=useState({collectionId:'',parentId:'',name:''});
  const [historyResult,setHistoryResult]=useState<any>(null);
  const [collapsed,setCollapsed]=useState<Record<string,boolean>>(()=>{try{return JSON.parse(localStorage.getItem('api-collapsed')||'{}');}catch{return {};}});
  useEffect(()=>{localStorage.setItem('api-collapsed',JSON.stringify(collapsed));},[collapsed]);
  const toggle=(key:string)=>setCollapsed(v=>({...v,[key]:!v[key]}));
  const [sidebar,setSidebar]=useState(260),[split,setSplit]=useState(54),[ready,setReady]=useState(false);
  const [expandedPane,setExpandedPane]=useState<Pane|null>(null),[popupPane,setPopupPane]=useState<Pane|null>(null);
  const popupDialog=useRef<HTMLElement>(null),popupTrigger=useRef<HTMLButtonElement>(null);
  const tab=tabs.find(t=>t.key===active),node=nodeOf(tab),request=node?.request;
  const result=results[active]||null;
  const setResult=(value:any,key=active)=>setResults(all=>({...all,[key]:value}));
  const updateRun=(key:string,id:string,previewKey:string|undefined,value:any)=>setResults(all=>
    all[key]?.id===id&&all[key].previewKey===previewKey?{...all,[key]:value}:all
  );
  const structureBusy=useRef<TreeChange|null>(null),[changingStructure,setChangingStructure]=useState(false);
  const draggedRequest=useRef<{collectionId:string,itemId:string}|null>(null);
  const [dropIndicator,setDropIndicator]=useState<{key:string,position:DropPosition}|null>(null);
  const saves=useRef(new Map<string,Promise<Doc|undefined>>());
  const [menu,setMenu]=useState<{target:Tab,x:number,y:number}|null>(null),[actionTarget,setActionTarget]=useState<Tab>(),[rename,setRename]=useState('');
  const dialogTarget=actionTarget||tab;
  const protocol=request?.['x-codex-api-client']?.protocol;
  const showResponse=!protocol&&(!!request||!!result);
  const popup=tab&&!protocol?popupPane:null;
  const paneView=popup||expandedPane;
  useDialogFocus(popupDialog,()=>setPopupPane(null),!!popup,popupTrigger);
  function openPanePopup(pane:Pane,trigger:HTMLButtonElement){
    popupTrigger.current=trigger;
    setMenu(null);
    setPopupPane(pane);
  }
  function targetOf(doc:Doc,itemId?:string):Tab{const draft=latest.current.tabs.find(t=>t.doc.kind===doc.kind&&t.doc.id===doc.id);return {key:`${doc.kind}:${doc.id}:${itemId||'root'}`,doc:draft?.doc||doc,itemId,dirty:draft?.dirty||false};}
  function rowMenu(e:React.MouseEvent,doc:Doc,itemId?:string){e.preventDefault();const r=e.currentTarget.getBoundingClientRect();setMenu({target:targetOf(doc,itemId),x:e.type==='contextmenu'?e.clientX:r.right,y:e.type==='contextmenu'?e.clientY:r.bottom+4});}
  const latest=useRef({tab,tabs});latest.current={tab,tabs};
  function activateTab(next:Tab|undefined){if(next?.key!==active){setExpandedPane(null);setPopupPane(null);}setActive(next?.key||'');setEditorTab(next?(editorViews.current.get(next.key)||(next.doc.kind!=='collection'?'变量':nodeOf(next)?.request?'参数':'概览')):'参数');setScriptStage(next?scriptViews.current.get(next.key)||'prerequest':'prerequest');}
  const safe=async(fn:()=>Promise<any>)=>{setError('');try{return await fn();}catch(e){setError(e instanceof Error?e.message:String(e));return undefined;}};
  const preferencesHydrated=useRef(false),savedPreferences=useRef(''),preferenceWrites=useRef(Promise.resolve());
  async function persistPreferences(preferences:any){
    for(let attempt=0;attempt<3;attempt++){
      const current=await call<State>('api_workspace_state'),doc=current.settings;
      try{
        await call('api_document_put',{kind:'settings',id:'default',revision:doc?.revision||0,data:{...doc?.data,selectedEnvironment:preferences.selectedEnvironment,ui:{...doc?.data.ui,...preferences.ui}}});
        return;
      }catch(error){if(attempt===2||!String(error).includes('CONFLICT'))throw error;}
    }
  }
  async function hydratePreferences(s:State){
    if(preferencesHydrated.current)return;
    preferencesHydrated.current=true;
    const data=s.settings?.data||{},ui=data.ui||{};
    const selected=typeof data.selectedEnvironment==='string'?data.selectedEnvironment:localStorage.getItem('api-environment')||'';
    const preferences={selectedEnvironment:s.environments.some(e=>e.id===selected)?selected:'',ui:{theme:['light','dark'].includes(ui.theme)?ui.theme:(localStorage.getItem('api-theme')==='dark'?'dark':'light'),sidebarOpen:typeof ui.sidebarOpen==='boolean'?ui.sidebarOpen:true,responseTab:['正文','响应头','Cookie','断言','日志','变量变化'].includes(ui.responseTab)?ui.responseTab:'正文'}};
    setTheme(preferences.ui.theme);setEnvironment(preferences.selectedEnvironment);setSidebarOpen(preferences.ui.sidebarOpen);setResponseTab(preferences.ui.responseTab);
    savedPreferences.current=JSON.stringify(preferences);
    if((data.selectedEnvironment===undefined&&localStorage.getItem('api-environment')!==null)||(ui.theme===undefined&&localStorage.getItem('api-theme')!==null))await persistPreferences(preferences);
  }
  useEffect(()=>{
    if(!ready||!preferencesHydrated.current)return;
    const preferences={selectedEnvironment:environment,ui:{theme,sidebarOpen,responseTab}},serialized=JSON.stringify(preferences);
    if(serialized===savedPreferences.current)return;
    savedPreferences.current=serialized;
    preferenceWrites.current=preferenceWrites.current.then(()=>persistPreferences(preferences)).catch(error=>{setError(String(error));});
  },[ready,theme,environment,sidebarOpen,responseTab]);
  const refresh=async()=>{const s=await call<State>('api_workspace_state');await hydratePreferences(s);setState(s);setTabs(all=>all.flatMap(t=>{if(t.dirty)return [t];const fresh=(t.doc.kind==='collection'?s.collections:t.doc.kind==='environment'?s.environments:s.globals?[s.globals]:[]).find(d=>d.id===t.doc.id&&d.kind===t.doc.kind);if(!fresh||(t.itemId&&!findItem(fresh.data,t.itemId)))return [];return [fresh.revision>t.doc.revision?{...t,doc:clone(fresh)}:t];}));setReady(true);return s;};
  useEffect(()=>{if(active&&!tabs.some(t=>t.key===active)){activateTab(tabs[0]);}},[tabs,active]);
  useEffect(()=>{safe(refresh);const timer=setInterval(()=>{refresh().catch(()=>{});},4000);return()=>clearInterval(timer);},[]);
  useEffect(()=>{document.documentElement.dataset.theme=theme;if(ready)localStorage.setItem('api-theme',theme);},[theme,ready]);
  useEffect(()=>{if(ready)localStorage.setItem('api-environment',environment);},[environment,ready]);
  useEffect(()=>{if(ready&&environment&&!state.environments.some(e=>e.id===environment))setEnvironment('');},[ready,state.environments,environment]);
  useEffect(()=>{const before=(e:BeforeUnloadEvent)=>{if(latest.current.tabs.some(t=>t.dirty)){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',before);return()=>window.removeEventListener('beforeunload',before);},[]);
  useEffect(()=>{const key=(e:KeyboardEvent)=>{if((e.metaKey||e.ctrlKey)&&e.key==='s'){e.preventDefault();if(paneView!=='response'&&!structureBusy.current&&!document.querySelector(blockingDialog))safe(requestSave);}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);});
  useEffect(()=>{
    const openKeys=new Set(tabs.map(t=>t.key));
    setResults(all=>{
      const closed=Object.keys(all).filter(key=>!openKeys.has(key));
      if(!closed.length)return all;
      const next={...all};
      for(const key of closed)delete next[key];
      return next;
    });
  },[tabs]);
  const runningIds=Object.entries(results).filter(([,r])=>r.status==='running'&&!r.introspecting).map(([key,r])=>[key,r.id,r.previewKey]);
  useEffect(()=>{
    if(!runningIds.length)return;
    let alive=true,polling=false;
    const poll=async()=>{
      if(polling)return;
      polling=true;
      try {
        await Promise.all(runningIds.map(async([key,id,previewKey])=>{
          try {
            const r=await pollRun(id,previewKey);
            if(alive&&r.status!=='running')await refresh().catch(()=>{});
            if(alive)updateRun(key,id,previewKey,r);
          } catch(e){if(alive)setError(String(e));}
        }));
      } finally {polling=false;}
    };
    const timer=setInterval(poll,500);poll();return()=>{alive=false;clearInterval(timer);};
  },[JSON.stringify(runningIds)]);

  function open(doc:Doc,itemId?:string,temporary=false){
    const key=doc.kind+':'+doc.id+':'+(itemId||'root');
    const instance=uid();
    setTabs(all=>{if(all.some(t=>t.key===key))return all;const existing=all.find(t=>t.doc.kind===doc.kind&&t.doc.id===doc.id);return [...all,{key,instance,doc:clone(existing?.doc||doc),itemId,temporary,dirty:temporary||existing?.dirty||false}];});
    activateTab({key,doc,itemId,temporary,dirty:temporary});
  }
  function edit(patch:(draft:any)=>void){
    // Request moves and first saves rebase late edits, including completed uploads.
    if(!tab||structureBusy.current==='tree')return;
    setTabs(all=>{const current=all.find(t=>t.key===tab.key||(tab.temporary&&t.itemId===tab.itemId));if(!current)return all;const doc=clone(current.doc),node=nodeOf({...current,doc});if(!node)return all;patch(node);return all.map(t=>t.doc.kind===doc.kind&&t.doc.id===doc.id?{...t,doc,dirty:true}:t);});
  }
  async function requestSave(){
    const current=latest.current.tab;
    if(!current?.temporary)return save(current);
    if(startLock.current||results[current.key]?.status==='running')return;
    setDraftDestination({collectionId:state.collections[0]?.id||'',parentId:'',name:''});
    setModal('save-draft');
  }
  async function save(current=tab):Promise<Doc|undefined>{
    if(!current||current.temporary)return;
    const key=current.doc.kind+':'+current.doc.id,pending=saves.current.get(key);
    if(pending){const saved=await pending,next=latest.current.tabs.find(t=>t.doc.kind===current!.doc.kind&&t.doc.id===current!.doc.id);return next?save({...current,doc:next.doc,dirty:next.dirty}):saved;}
    const live=latest.current.tabs.find(t=>t.doc.kind===current!.doc.kind&&t.doc.id===current!.doc.id);
    current=live?{...current,doc:live.doc,dirty:live.dirty}:current;
    if(!current.dirty)return current.doc;
    const snapshot=JSON.stringify(current.doc.data),draft=current;
    const saving=(async()=>{
      const saved=await call<Doc>('api_document_put',{kind:draft.doc.kind,id:draft.doc.id,revision:draft.doc.revision,data:draft.doc.data});
      setTabs(all=>all.map(t=>{if(t.doc.id!==saved.id||t.doc.kind!==saved.kind)return t;return JSON.stringify(t.doc.data)!==snapshot?{...t,doc:{...t.doc,revision:saved.revision},dirty:true}:{...t,doc:clone(saved),dirty:false};}));
      await refresh();setNotice('已保存');return saved;
    })();
    saves.current.set(key,saving);try{return await saving;}finally{saves.current.delete(key);}
  }
  async function saveDraft(){
    return changeTree(async()=>{
      const current=latest.current.tab;
      if(!current?.temporary)return;
      const item=nodeOf(current),snapshot=JSON.stringify(item);
      const {collectionId,parentId,name}=draftDestination;
      if(!item?.name?.trim())throw Error('请输入请求名称');
      const isNew=collectionId==='';
      if(isNew&&!name.trim())throw Error('请输入集合名称');
      if(!isNew)await saves.current.get('collection:'+collectionId);
      const destination=isNew?null:await call<Doc>('api_document_get',{kind:'collection',id:collectionId});
      if(!isNew&&!destination)throw Error('目标集合不存在，请选择其他集合');
      const destinationDraft=latest.current.tabs.find(t=>t.dirty&&!t.temporary&&t.doc.kind==='collection'&&t.doc.id===destination?.id);
      if(destinationDraft&&destinationDraft.doc.revision!==destination?.revision)throw Error('目标集合已更新，请先处理该集合的未保存修改');
      const data=destination?clone(destination.data):{info:{name:name.trim()},item:[]};
      const parent=parentId?findItem(data,parentId)?.item:data;
      if(!Array.isArray(parent?.item))throw Error('目标文件夹不存在，请重新选择');
      if(findItem(data,item.id))throw Error('该请求已存在于目标集合，请刷新工作区');
      parent.item.push(item);
      const saved=await call<Doc>('api_document_put',{kind:'collection',id:destination?.id||current.doc.id,revision:destination?.revision||0,data});
      const nextKey=`collection:${saved.id}:${item.id}`;
      setTabs(all=>{
        const lateItem=nodeOf(all.find(t=>t.key===current.key));
        const lateEdit=!!lateItem&&JSON.stringify(lateItem)!==snapshot;
        const existing=all.find(t=>t.key!==current.key&&t.dirty&&t.doc.kind==='collection'&&t.doc.id===saved.id);
        let doc=saved;
        if(existing||lateEdit){
          doc=clone(existing?{...existing.doc,revision:saved.revision}:saved);
          if(existing){
            const parent=parentId?findItem(doc.data,parentId)?.item:doc.data;
            parent.item.push(findItem(saved.data,item.id)?.item);
          }
          if(lateEdit){
            const savedItem=findItem(doc.data,item.id);
            if(savedItem)savedItem.parent.item[savedItem.index]=lateItem;
          }
        }
        const dirty=!!existing||lateEdit;
        return all.map(t=>t.key===current.key?{key:nextKey,instance:t.instance,doc,itemId:item.id,dirty}:t.doc.kind==='collection'&&t.doc.id===saved.id?{...t,doc,dirty}:t);
      });
      if(nextKey!==current.key){
        if(editorViews.current.has(current.key))editorViews.current.set(nextKey,editorViews.current.get(current.key)!);
        if(scriptViews.current.has(current.key))scriptViews.current.set(nextKey,scriptViews.current.get(current.key)!);
        setResults(all=>{const {[current.key]:previous,...rest}=all;return previous?{...rest,[nextKey]:previous}:all;});
      }
      setActive(key=>key===current.key?nextKey:key);
      setCollapsed(v=>({...v,[saved.id]:false,...(parentId?{[saved.id+':'+parentId]:false}:{})}));
      setCollectionSearch('');setSidebarOpen(true);setSection('collections');
      setModal('');setNotice('已保存');await refresh();
    },'request-save');
  }
  async function reloadCurrent(){if(!tab)return;const fresh=await call<Doc>('api_document_get',{kind:tab.doc.kind,id:tab.doc.id});setTabs(all=>all.filter(t=>t.doc.id!==fresh.id||t.doc.kind!==fresh.kind||!t.itemId||findItem(fresh.data,t.itemId)).map(t=>t.doc.id===fresh.id&&t.doc.kind===fresh.kind?{...t,doc:fresh,dirty:false}:t));setError('');}
  async function newCollection(){setCollectionSearch('');const doc=await call<Doc>('api_document_put',{kind:'collection',revision:0,data:{info:{name:'新集合'},item:[]}});await refresh();open(doc);}
  async function newEnvironment(){const doc=await call<Doc>('api_document_put',{kind:'environment',revision:0,data:{name:'新环境',values:[]}});await refresh();setEnvironment(doc.id);open(doc);}
  async function changeTree(action:()=>Promise<void>,type:TreeChange='tree'){if(structureBusy.current)return;structureBusy.current=type;setChangingStructure(true);try{await action();}finally{structureBusy.current=null;setChangingStructure(false);}}
  async function newItem(folder=false,target=tab){return changeTree(async()=>{
    setCollectionSearch('');
    if(target?.temporary)target=undefined;
    let doc:Doc|undefined;if(target?.doc.kind==='collection')doc=await save(target);else doc=state.collections[0];
    if(!doc){doc=await call<Doc>('api_document_put',{kind:'collection',revision:0,data:{info:{name:'新集合'},item:[]}});await refresh();}
    const item=folder?{name:'新文件夹',item:[]}:{name:'新请求',request:{method:'GET',url:'',header:[]},event:[]};
    const parentId=target?.itemId&&nodeOf(target)?.item?target.itemId:undefined;
    const saved=await call<Doc>('api_item_edit',{collectionId:doc.id,revision:doc.revision,operation:'upsert',parentId,item,position:(parentId?findItem(doc.data,parentId)?.item.item:doc.data.item)?.length||0});
    setTabs(all=>all.map(t=>t.doc.id===doc!.id&&!t.dirty?{...t,doc:clone(saved)}:t));
    setCollapsed(v=>({...v,[doc!.id]:false,...(parentId?{[doc!.id+':'+parentId]:false}:{})}));
    const container=parentId?findItem(saved.data,parentId)?.item:saved.data;
    await refresh();open(saved,container.item.at(-1).id);
  });}
  async function treeAction(operation:string,target=tab){return changeTree(async()=>{
    if(!target?.itemId)return;const doc=await save(target);if(!doc)return;
    const saved=await call<Doc>('api_item_edit',{collectionId:doc.id,itemId:target.itemId,operation,revision:doc.revision,...(operation==='move'?{parentId:moveTarget||undefined,position:movePosition}:{})});
    setTabs(all=>all.filter(t=>operation!=='delete'||t.doc.id!==saved.id||!t.itemId||findItem(saved.data,t.itemId)).map(t=>t.doc.id===saved.id&&!t.dirty?{...t,doc:clone(saved)}:t));await refresh();setModal('');
    if(operation==='delete'){if(latest.current.tab?.doc.id===saved.id&&latest.current.tab.itemId&&!findItem(saved.data,latest.current.tab.itemId))setActive('');}else setNotice(operation==='duplicate'?'已复制，可在左侧打开副本':'已移动');
  });}
  async function moveDroppedRequest(doc:Doc,itemId:string,targetId:string|undefined,placement:DropPosition){
    return changeTree(async()=>{
      const pending=saves.current.get('collection:'+doc.id);
      const base=(pending&&await pending)||targetOf(doc,itemId).doc;
      const source=findItem(base.data,itemId),target=targetId?findItem(base.data,targetId):null;
      if(!source?.item.request||(targetId&&!target))return;
      const parent=placement==='inside'?(target?.item||base.data):target!.parent;
      if(!Array.isArray(parent.item))return;
      const parentId=parent===base.data?undefined:parent.id;
      let position=placement==='inside'?parent.item.length:target!.index+(placement==='after'?1:0);
      if(source.parent===parent&&source.index<position)position--;
      if(source.parent===parent&&source.index===position)return;

      const saved=await call<Doc>('api_item_edit',{collectionId:doc.id,itemId,operation:'move',revision:base.revision,parentId,position});
      setTabs(all=>{
        const sameCollection=(t:Tab)=>t.doc.kind==='collection'&&t.doc.id===saved.id;
        const draft=all.find(t=>sameCollection(t)&&t.dirty);
        const draftDoc=draft&&{...draft.doc,revision:saved.revision,data:moveItem(draft.doc.data,itemId,parentId,position)};
        return all.map(t=>sameCollection(t)?{...t,doc:t.dirty&&draftDoc?draftDoc:saved}:t);
      });
      if(placement==='inside'&&targetId)setCollapsed(v=>({...v,[doc.id+':'+targetId]:false}));
      await refresh();setNotice('已移动');
    },'request-drag');
  }
  async function removeDoc(target=tab){if(!target)return;target=targetOf(target.doc,target.itemId);await call('api_document_delete',{kind:target.doc.kind,id:target.doc.id,revision:target.doc.revision});setTabs(all=>all.filter(t=>t.doc.id!==target.doc.id||t.doc.kind!==target.doc.kind));if(latest.current.tab?.doc.id===target.doc.id)setActive('');await refresh();}
  async function copyCollection(target=tab){if(!target)return;const doc=await save(target);if(!doc)return;const copied=await call<Doc>('api_document_duplicate',{kind:'collection',id:doc.id});await refresh();setModal('');open(copied);}
  async function renameTarget(){const target=dialogTarget;if(!target||!rename.trim())return;await changeTree(async()=>{const doc=await save(target);if(!doc)return;const data=clone(doc.data),n=target.itemId?findItem(data,target.itemId)?.item:data;if(!n)throw Error('该项目已被删除，请刷新工作区');if(n.info)n.info.name=rename.trim();else n.name=rename.trim();const saved=await call<Doc>('api_document_put',{kind:doc.kind,id:doc.id,revision:doc.revision,data});setTabs(all=>all.map(t=>t.doc.id===doc.id?{...t,doc:saved,dirty:false}:t));await refresh();setModal('');});}
  async function start(collectionRun=false,target=tab){
    if(structureBusy.current||!target||target.doc.kind!=='collection'||startLock.current||results[target.key]?.status==='running')return;
    startLock.current=true;setBusy(true);try{
      let r;
      const environmentId=environment||undefined,previewKey=uid();
      const source=latest.current.tabs.find(t=>t.key===target.key);
      if(target.temporary){
        r=await call('api_run_draft',{item:nodeOf(target),environmentId,previewKey});
      }else{
        const saved=await save(target);if(!saved)return;
        const args:any={collectionId:saved.id,environmentId,itemId:target.itemId,previewKey};
        if(collectionRun)Object.assign(args,{options:runOptions,dataText,dataFormat});
        r=await call('api_run_start',args);
        if(!source)open(saved,target.itemId);
      }
      // A closed and reopened request has the same document key but a new tab.
      if(source&&!latest.current.tabs.some(t=>t.key===source.key&&t.instance===source.instance))return;
      setResult(pendingRun(r.runId,previewKey),target.key);
      if(source&&latest.current.tab?.key!==source.key){setModal('');return;}
      setResponseIndex(0);setResponseTab('正文');setModal('');
    }finally{startLock.current=false;setBusy(false);}
  }
  useEffect(()=>{const key=(e:KeyboardEvent)=>{if(!(e.metaKey||e.ctrlKey)||e.isComposing||document.querySelector(blockingDialog))return;if(e.key==='Enter'&&paneView!=='response'&&request&&!busy&&!running){e.preventDefault();if(!e.repeat&&rawUrl(request).trim())safe(()=>start());}else if(e.key.toLowerCase()==='k'&&!popup){e.preventDefault();setSidebarOpen(true);setSection('collections');requestAnimationFrame(()=>collectionSearchInput.current?.focus());}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);});
  async function introspectGraphql(){
    const current=latest.current.tab;if(!current?.itemId)throw Error('请先选择 GraphQL 请求');
    const environmentId=environment||undefined;
    const saved=current.temporary?current.doc:await save(current);
    if(!saved)throw Error('保存请求失败');
    const previewKey=uid();
    const {runId}=current.temporary
      ?await call('api_run_draft',{item:nodeOf(current),environmentId,introspect:true,previewKey})
      :await call('api_graphql_introspect',{collectionId:saved.id,itemId:current.itemId,environmentId,previewKey});
    const deadline=Date.now()+125000;
    const pending=pendingRun(runId,previewKey);
    if(latest.current.tabs.some(t=>t.key===current.key&&t.instance===current.instance))setResult({...pending,introspecting:true},current.key);
    try {
      while(Date.now()<deadline){
        const result=await pollRun(runId,previewKey);
        if(result.status!=='running'){
          updateRun(current.key,runId,previewKey,result);
          await refresh();
          if(result.status!=='completed')throw Error(result.errors?.map((e:any)=>e.message).join('；')||'Schema 查询失败');
          const response=result.responses?.at(-1);if(!response||response.code>=400)throw Error('Schema HTTP 请求失败：'+(response?.code||'无响应'));
          return JSON.parse(response.body);
        }
        await new Promise(r=>setTimeout(r,300));
      }
      await call('api_run_cancel',{runId});throw Error('Schema 查询超时');
    } catch(error) {
      // Resume normal polling if the dedicated schema poll was interrupted.
      updateRun(current.key,runId,previewKey,pending);
      throw error;
    }
  }
  async function upload(file:File){const data=new Uint8Array(await file.arrayBuffer());let binary='';for(let i=0;i<data.length;i+=8192)binary+=String.fromCharCode(...data.subarray(i,i+8192));const r=await call('api_file_upload',{name:file.name,base64:btoa(binary)});return r.path as string;}
  async function exportCurrent(format='postman',target=tab){if(!target)return;await save(target);const r=await call('api_export',{kind:target.doc.kind,id:target.doc.id,format,itemId:target.itemId});await download(r.name,r.text||stringify(r.data));if(r.warnings?.length)setNotice(r.warnings.join("；"));}
  async function loadImportFiles(files:File[],directory=false){
    if(files.length>100||files.reduce((n,f)=>n+f.size,0)>20*1024*1024)throw Error('依赖文件最多 100 个，总计 20 MB');
    const entries=await Promise.all(files.map(async f=>[directory?f.webkitRelativePath.split('/').slice(1).join('/'):f.name,await f.text()]));
    setImportFiles(Object.fromEntries(entries));setImportDone(false);
  }
  async function importNow(){
    if(transferLock.current||importDone)return;transferLock.current=true;setTransferBusy(true);
    try{
      const r=await call('api_import_interactive',{text:importText,localFiles:importFiles});setImportDone(true);
      if(r.draft){
        open(r.draft,r.draft.data.item[0].id,true);
        setModal('');setImportText('');
        setNotice(['已打开临时请求',...r.warnings].join('。'));
        return;
      }
      setImportWarnings(r.warnings);await refresh();
      if(r.document){if(r.document.kind==='environment')setEnvironment(r.document.id);open(r.document);}
      setNotice(r.documents?`导入成功：${r.collectionCount} 个集合、${r.environmentCount} 个环境`:'导入成功');
      if(!r.warnings.length){setModal('');setImportText('');}
    }finally{transferLock.current=false;setTransferBusy(false);}
  }
  async function exportAll(){
    if(transferLock.current)return;transferLock.current=true;setTransferBusy(true);
    try{
      const dirty=new Map(latest.current.tabs.filter(t=>t.dirty&&!t.temporary).map(t=>[t.doc.kind+':'+t.doc.id,t]));
      for(const draft of dirty.values())await save(draft);
      const r=await call('api_workspace_export');await download(r.name,stringify(r.data));setModal('');setNotice('已导出全部集合、环境和 API 脚本');
    }finally{transferLock.current=false;setTransferBusy(false);}
  }
  async function globalVars(){const d=state.globals||await call<Doc>('api_document_put',{kind:'globals',id:'default',revision:0,data:{name:'全局变量',values:[]}});await refresh();open(d);}
  function ask(text:string,action:()=>void){setConfirm({text,action});}
  function resize(e:React.PointerEvent,target:'sidebar'|'split'){
    const bounds=e.currentTarget.parentElement!.getBoundingClientRect();const move=(ev:PointerEvent)=>target==='sidebar'?setSidebar(Math.max(180,Math.min(480,ev.clientX-bounds.left))):setSplit(Math.max(25,Math.min(75,(ev.clientY-bounds.top)/bounds.height*100)));
    const end=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end);};window.addEventListener('pointermove',move);window.addEventListener('pointerup',end);
  }
  function menuButton(doc:Doc,itemId?:string){const target=targetOf(doc,itemId);return <button className="tree-more" aria-label={'操作 '+titleOf(target)} aria-haspopup="menu" aria-expanded={menu?.target.key===target.key} disabled={changingStructure} onClick={e=>rowMenu(e,doc,itemId)}><TreeIcon name="more"/></button>;}
  const treeQuery=collectionSearch.trim().toLocaleLowerCase();
  const matchesTree=(item:any):boolean=>!treeQuery||String(item.name||item.info?.name||'').toLocaleLowerCase().includes(treeQuery)||rawSearch(item).includes(treeQuery)||(item.item||[]).some(matchesTree);
  const rawSearch=(item:any)=>item.request?(item.request.method+' '+rawUrl(item.request)).toLocaleLowerCase():'';
  function endRequestDrag(){
    draggedRequest.current=null;
    setDropIndicator(null);
  }
  function treeDropProps(doc:Doc,item?:any){
    const key=JSON.stringify([doc.id,item?.id]);
    function dropPosition(e:React.DragEvent<HTMLDivElement>):DropPosition|undefined{
      const source=draggedRequest.current;
      if(structureBusy.current||source?.collectionId!==doc.id||source.itemId===item?.id||!e.dataTransfer.types.includes(requestDragType))return;
      if(!item)return 'inside';
      const bounds=e.currentTarget.getBoundingClientRect();
      const offset=(e.clientY-bounds.top)/bounds.height;
      if(item.item&&offset>=0.25&&offset<=0.75)return 'inside';
      return offset<0.5?'before':'after';
    }
    return {
      'data-drop-position':dropIndicator?.key===key?dropIndicator.position:undefined,
      onDragOver(e:React.DragEvent<HTMLDivElement>){
        const position=dropPosition(e);
        if(!position)return;
        e.preventDefault();
        e.dataTransfer.dropEffect='move';
        setDropIndicator(v=>v?.key===key&&v.position===position?v:{key,position});
      },
      onDragLeave(e:React.DragEvent<HTMLDivElement>){
        if(e.relatedTarget instanceof Node&&e.currentTarget.contains(e.relatedTarget))return;
        setDropIndicator(v=>v?.key===key?null:v);
      },
      onDrop(e:React.DragEvent<HTMLDivElement>){
        const placement=dropPosition(e),source=draggedRequest.current;
        endRequestDrag();
        if(!placement||!source||e.dataTransfer.getData(requestDragType)!==source.itemId)return;
        e.preventDefault();
        safe(()=>moveDroppedRequest(doc,source.itemId,item?.id,placement));
      }
    };
  }
  function renderTree(doc:Doc,items:any[],depth=0,showAll=false):React.ReactNode{
    return items.filter(item=>showAll||matchesTree(item)).map(item=>{
      const key=doc.id+':'+item.id;
      return <React.Fragment key={item.id}>
        <div {...treeDropProps(doc,item)} onContextMenu={e=>rowMenu(e,doc,item.id)}
          draggable={Boolean(item.request)&&!changingStructure}
          onDragStart={e=>{
            if(!item.request||structureBusy.current){e.preventDefault();return;}
            draggedRequest.current={collectionId:doc.id,itemId:item.id};
            e.dataTransfer.setData(requestDragType,item.id);
            e.dataTransfer.effectAllowed='move';
            setMenu(null);
          }}
          onDragEnd={endRequestDrag}
          className={'tree-row '+(active===`collection:${doc.id}:${item.id}`?'selected':'')} style={{paddingLeft:12+depth*16}}>
          {item.item?<><button className="tree-toggle" aria-label={(collapsed[key]?'展开 ':'收起 ')+item.name} aria-expanded={!collapsed[key]} onClick={()=>toggle(key)}><TreeIcon name={collapsed[key]?'right':'down'}/></button><TreeIcon name="folder"/></>:<span className={'tree-symbol '+(item.request?.method||'GET').toLowerCase()}>{item.request?.method||'GET'}</span>}
          <button className="tree-name" title={item.name} onClick={()=>{if(item.item)toggle(key);open(doc,item.id);}}>{item.name}</button>
          {menuButton(doc,item.id)}
        </div>
        {item.item&&(treeQuery||!collapsed[key])&&renderTree(doc,item.item,depth+1,showAll||String(item.name).toLocaleLowerCase().includes(treeQuery))}
      </React.Fragment>;
    });
  }
  function chooseTree(action:string,target:Tab){setMenu(null);setActionTarget(target);if(action==='open')open(target.doc,target.itemId);else if(action==='request'||action==='folder')safe(()=>newItem(action==='folder',target));else if(action==='rename'){setRename(titleOf(target));setModal('rename');}else if(action==='duplicate')safe(()=>target.itemId?treeAction('duplicate',target):copyCollection(target));else if(action==='move'){setMoveTarget('');setMovePosition(0);setModal('move');}else if(action==='run'){if(nodeOf(target)?.request)safe(()=>start(false,target));else setModal('runner');}else if(action==='export')safe(()=>exportCurrent(nodeOf(target)?.request?'curl':'postman',target));else if(action==='delete')ask('确认删除 '+titleOf(target)+'？'+(nodeOf(target)?.item?'其中的文件夹和请求也将删除。':''),()=>safe(()=>target.itemId?treeAction('delete',target):removeDoc(target)));}
  const selectedResponse=result?.responses?.[responseIndex]||result?.responses?.at(-1);

  const variableValues=new Map<string,{value:string,source:string}>();
  const draftData=(kind:string,id:string,fallback:any)=>tabs.find(t=>t.dirty&&t.doc.kind===kind&&t.doc.id===id)?.doc.data||fallback;
  const addVariables=(rows:any[],source:string)=>{for(const row of rows||[])if(!row.disabled&&row.enabled!==false)variableValues.set(row.key,{value:row.type==='secret'||row.sensitive||row.secretRef?'••••••••':String(row.value??''),source});};
  addVariables(draftData('globals','default',state.globals?.data)?.values,'全局变量');
  const variableCollection=tab?.doc.kind==='collection'?draftData('collection',tab.doc.id,state.collections.find(c=>c.id===tab.doc.id)?.data||tab.doc.data):null;
  if(variableCollection)addVariables(variableCollection.variable,'集合变量');
  const selectedEnvironment=state.environments.find(e=>e.id===environment);
  if(selectedEnvironment)addVariables(draftData('environment',selectedEnvironment.id,selectedEnvironment.data).values,'环境：'+selectedEnvironment.data.name);
  if(tab?.itemId&&variableCollection&&compatibilityMode(variableCollection)==='extended')for(const parent of findItem(variableCollection||tab.doc.data,tab.itemId)?.parents||[])addVariables(parent.variable,'文件夹：'+parent.name);
  const running=result?.status==='running';
  function paneControls(pane:Pane){
    const label=pane==='request'?'请求区':'响应区';
    const isPopup=popup===pane,expanded=expandedPane===pane;
    const opposite=pane==='request'?'response':'request';
    return <div className="pane-controls">
      {!popup&&expanded&&showResponse&&<button type="button" onClick={()=>{
        setExpandedPane(opposite);
        requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>(`.${opposite}-pane [aria-label="恢复分屏"]`)?.focus({preventScroll:true}));
      }}>{opposite==='request'?'查看请求':'查看响应'}</button>}
      {!popup&&<button type="button" aria-label={expanded?(showResponse?'恢复分屏':'还原请求区'):'展开'+label} onClick={()=>setExpandedPane(expanded?null:pane)}>{expanded?(showResponse?'恢复分屏':'还原'):'展开'}</button>}
      <button type="button" data-dialog-focus={isPopup||undefined} aria-label={isPopup?'关闭弹窗':'弹窗查看'+(pane==='request'?'请求':'响应')} onClick={e=>isPopup?setPopupPane(null):openPanePopup(pane,e.currentTarget)}>{isPopup?'关闭弹窗':'弹窗'}</button>
    </div>;
  }
  function paneProps(pane:Pane){
    const isPopup=popup===pane;
    return {hidden:!!paneView&&paneView!==pane,ref:isPopup?popupDialog:undefined,role:isPopup?'dialog':undefined,'aria-modal':isPopup||undefined,'aria-label':isPopup?(pane==='request'?'请求区':'响应区'):undefined,tabIndex:isPopup?-1:undefined,className:pane+'-pane'+(isPopup?' pane-popup':'')};
  }

  return <div className="app-shell">
    <header className="app-header" inert={!!popup}>
      <div className="brand"><span className="brand-mark"><BrandIcon/></span><b>API Client</b></div>
      <div className="workspace-toolbar">
        <button className="sidebar-toggle" aria-label={sidebarOpen?'收起集合侧栏':'展开集合侧栏'} aria-expanded={sidebarOpen} onClick={()=>setSidebarOpen(v=>!v)}>☰<span>侧栏</span></button>
        <EnvironmentPicker environments={state.environments} globals={state.globals} value={environment} onSelect={setEnvironment} onEdit={doc=>open(doc as Doc)} onCreate={()=>safe(newEnvironment)} onImport={()=>{setImportWarnings([]);setImportFiles({});setModal('import');}} onGlobals={()=>safe(globalVars)}/>
      </div>
      <div className="header-actions">
        <span className="connection" title={ready?'本地工作区':'连接中…'}><i aria-hidden="true"/><span>{ready?'本地工作区':'连接中…'}</span></span>
        <button aria-label="切换主题" onClick={()=>setTheme(theme==='light'?'dark':'light')}>{theme==='light'?'☾':'☀'}</button>
        <button onClick={()=>{setSettingsRevision(state.settings?.revision||0);setSettingsText(stringify({...state.defaults,...state.settings?.data}));setModal('settings');}}>设置</button>
      </div>
    </header>
    <div className={"workspace"+(sidebarOpen?"":" sidebar-hidden")} style={{gridTemplateColumns:`${sidebar}px 5px 1fr`}}>
      <aside className="sidebar" hidden={!sidebarOpen} inert={!!popup}><div className="workspace-title"><span>我的工作区</span><button aria-label="刷新工作区" onClick={()=>safe(refresh)}>↻</button></div><div className="side-nav">{[['collections','集合'],['history','历史']].map(([key,label])=><button key={key} className={section===key?'active':''} onClick={()=>setSection(key)}>{label}</button>)}</div>
      <div className="side-tools">{section==='collections'?<><button onClick={()=>safe(newCollection)}>＋ 新建集合</button><button onClick={()=>{setImportWarnings([]);setImportFiles({});setModal('import');}}>导入</button><button onClick={()=>setModal('export-workspace')}>导出全部</button><button onClick={()=>setModal('backup')}>完整备份与恢复</button></>:<span className="muted">最近 100 次运行</span>}</div>
      <div className="collection-search"><input ref={collectionSearchInput} aria-label="搜索集合和请求" placeholder="搜索名称、URL…" value={collectionSearch} onChange={e=>setCollectionSearch(e.target.value)} onKeyDown={e=>{if(e.key==='Escape'){setCollectionSearch('');e.currentTarget.blur();}}}/>{collectionSearch&&<button aria-label="清空集合搜索" onClick={()=>{setCollectionSearch('');collectionSearchInput.current?.focus();}}>×</button>}</div><div className="side-scroll">{section==='collections'&&<>{!state.collections.length&&<div className="side-empty">创建一个集合，<br/>开始整理你的 API。</div>}{state.collections.filter(doc=>matchesTree(doc.data)).map(doc=><div className="collection" key={doc.id}><div {...treeDropProps(doc)} onContextMenu={e=>rowMenu(e,doc)} className={'collection-head '+(active===`collection:${doc.id}:root`?'selected':'')}><button className="tree-toggle" aria-label={(collapsed[doc.id]?'展开 ':'收起 ')+doc.data.info.name} aria-expanded={!collapsed[doc.id]} onClick={()=>toggle(doc.id)}><TreeIcon name={collapsed[doc.id]?'right':'down'}/></button><TreeIcon name="collection"/><button className="tree-name" onClick={()=>{toggle(doc.id);open(doc);}}>{doc.data.info.name}</button><small>{countRequests(doc.data)}</small>{menuButton(doc)}</div>{(treeQuery||!collapsed[doc.id])&&renderTree(doc,doc.data.item,0,doc.data.info.name.toLocaleLowerCase().includes(treeQuery))}</div>)}</>}
      {section==='collections'&&treeQuery&&!state.collections.some(doc=>matchesTree(doc.data))&&<div className="side-empty">没有匹配的集合或请求</div>}{section==='history'&&state.history.filter(h=>!treeQuery||h.name.toLocaleLowerCase().includes(treeQuery)).map(h=><button className="history-row" key={h.id} onClick={()=>safe(async()=>{const value=await historyRun(h.id);setResponseIndex(0);const doc=state.collections.find(c=>c.id===value.collectionId);if(doc){const itemId=value.itemId&&findItem(doc.data,value.itemId)?value.itemId:undefined;setResult(value,`collection:${doc.id}:${itemId||'root'}`);open(doc,itemId);}else{setHistoryResult(value);setModal('history');}})}><span className={'run-dot '+h.status}/><span><b>{h.name}</b><small>{new Date(h.createdAt).toLocaleString('zh-CN')} · {h.responses} 个响应</small></span><small>{h.failed?'失败 '+h.failed:h.status==='running'?'运行中':'查看'}</small></button>)}
      </div><footer className="sidebar-footer"><i/>数据保存在本机<span>v0.3</span></footer></aside>
      <div className="vertical-handle" hidden={!sidebarOpen} inert={!!popup} role="separator" aria-label="调整侧栏宽度" onPointerDown={e=>resize(e,'sidebar')}/>
      <main className="main"><div className="request-tabs" inert={!!popup}>{tabs.map(t=><div key={t.key} className={'request-tab '+(t.key===active?'active':'')}><button onClick={()=>{activateTab(t);}}><span className="tab-method">{nodeOf(t)?.request?.method||'◈'}</span>{titleOf(t)}{t.dirty&&<span className="dirty-dot"/>}</button><button aria-label={'关闭 '+titleOf(t)} onClick={()=>{const close=()=>{setTabs(all=>all.filter(v=>v.key!==t.key));if(active===t.key){const next=tabs.find(v=>v.key!==t.key);activateTab(next);}};t.dirty?ask(t.temporary?'关闭后将丢弃此未保存的请求。':'此集合或环境有未保存修改。关闭最后一个相关标签会丢失修改；其他相关标签仍会保留草稿。',close):close();}}>×</button></div>)}<button className="add-tab" aria-label="新建请求标签" onClick={()=>safe(()=>newItem())}>＋</button></div>
      {!popup&&(error||notice)&&<div className={'message '+(error?'error':'success')} role={error?'alert':'status'}><span>{error||notice}</span>{!tab?.temporary&&error.includes('CONFLICT')&&<button onClick={()=>ask('重新加载会丢弃此集合或环境所有标签的未保存修改。',()=>safe(reloadCurrent))}>重新加载当前内容</button>}<button aria-label="关闭提示" onClick={()=>{setError('');setNotice('');}}>×</button></div>}
      {tabs.filter(t=>nodeOf(t)?.request?.['x-codex-api-client']?.protocol).map(t=><ProtocolClient key={t.key} visible={t.key===active} request={nodeOf(t).request} collectionId={t.doc.id} itemId={t.itemId!} environmentId={environment} onSave={async()=>{
        if(structureBusy.current)throw Error('集合正在更新，请稍后重试');
        return save(latest.current.tabs.find(v=>v.key===t.key));
      }} onChange={patch=>edit(n=>patch(n.request))}/>)}
      {tab&&!protocol?<div className="editor-workspace" inert={changingStructure} aria-busy={changingStructure}>
        <div className="editor-top" hidden={!!paneView}><div className="breadcrumb">{tab.temporary?'临时请求':tab.doc.kind==='collection'?'集合':tab.doc.kind==='globals'?'全局变量':'环境'}<span>/</span>{titleOf(tab)}{tab.dirty&&<small>未保存</small>}</div></div>
        <div className={"panes "+(!showResponse?"document-panes":"")} data-pane-view={paneView||undefined}>
        {popup&&<div className="pane-backdrop" aria-hidden="true" onClick={()=>setPopupPane(null)}/>}
        <section {...paneProps('request')} style={{height:paneView?undefined:showResponse?split+'%':'100%'}}>
        <div className="name-row"><input aria-label="名称" className="name-input" value={node?.info?.name||node?.name||(tab.doc.kind==='globals'?'全局变量':'')} onChange={e=>edit(n=>{if(n.info)n.info.name=e.target.value;else n.name=e.target.value;})}/>{paneView&&tab.dirty&&<small className="unsaved-label">未保存</small>}<div className="editor-controls"><button title="保存修改（⌘ / Ctrl + S）" disabled={tab.temporary&&(busy||running)} onClick={()=>safe(requestSave)}>保存</button>{!tab.temporary&&<button aria-label="更多操作" onClick={()=>{setActionTarget(undefined);setModal('actions');}}>•••</button>}{(request||editorTab==='脚本'||paneView==='request')&&paneControls('request')}</div>{tab.doc.kind==='collection'&&!request&&<div className="inline-actions"><button onClick={()=>safe(()=>newItem())}>新建请求</button><button onClick={()=>safe(()=>newItem(true))}>新建文件夹</button>{!request&&<button className="primary" onClick={()=>{setActionTarget(undefined);setModal('runner');}}>{tab.itemId?'运行文件夹':'运行集合'}</button>}</div>}</div>
        {request&&<div className="url-bar"><select aria-label="请求协议" value="http" disabled={tab.temporary} title={tab.temporary?'保存到集合后可更改协议':undefined} onChange={e=>{setPopupPane(null);setExpandedPane(null);edit(n=>{n.request['x-codex-api-client']={...n.request['x-codex-api-client'],protocol:{version:1,type:e.target.value}};});}}><option value="http">HTTP</option><option value="sse">SSE</option><option value="websocket">WebSocket</option><option value="socketio">Socket.IO</option><option value="grpc">gRPC</option><option value="mqtt">MQTT</option><option value="mcp">MCP</option></select><select aria-label="请求方法" value={request.method||'GET'} onChange={e=>edit(n=>{n.request.method=e.target.value;})}>{['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'].map(m=><option key={m}>{m}</option>)}</select><UrlInput variables={variableValues} value={rawUrl(request)} onChange={value=>edit(n=>{n.request.url=value;delete n.request._query;})}/>{running?<button className="danger" onClick={()=>safe(()=>call('api_run_cancel',{runId:result.id}))}>取消</button>:<button aria-label="发送" title="发送请求（⌘ / Ctrl + Enter）" className="primary" disabled={busy||!rawUrl(request)} onClick={()=>safe(()=>start())}>发送<span>↗</span></button>}</div>}
        <nav className="editor-nav">{(tab.doc.kind!=='collection'?['变量']:request?['参数','认证','请求头','请求体','脚本','网络']:['概览','认证','脚本','变量']).map(label=><button key={label} aria-label={label} className={editorTab===label?'active':''} onClick={()=>{setEditorTab(label);editorViews.current.set(active,label);}}>{label}{label==='请求头'&&request?.header?.length>0&&<small>{request.header.length}</small>}</button>)}</nav>
        <div className="editor-content" key={tab.key+':'+editorTab}>
          {editorTab==='概览'&&<div className="overview"><div className="overview-heading"><TreeIcon name="collection"/><div><b>{tab.itemId?'文件夹概览':'集合概览'}</b><p className="muted">组织接口请求，共享认证、变量和脚本。</p></div></div><label>描述<textarea aria-label="描述" rows={4} value={typeof (node.info?.description??node.description)==='string'?(node.info?.description??node.description):(node.info?.description??node.description)?.content||''} onChange={e=>edit(n=>{if(n.info)n.info.description=e.target.value;else n.description=e.target.value;})}/></label>{!tab.itemId&&<label>兼容模式<select aria-label="集合兼容模式" value={compatibilityMode(node)} onChange={e=>edit(n=>{n['x-codex-api-client']={...n['x-codex-api-client'],compatibilityMode:e.target.value};})}><option value="strict">严格 Postman</option><option value="extended">文件夹变量扩展</option></select><p className="muted">严格模式：local &gt; data &gt; environment &gt; collection &gt; global；忽略文件夹变量。扩展模式：文件夹变量作为临时变量，优先于运行数据；既有文件夹集合保留此行为。</p></label>}<div className="overview-metrics"><div><b>{countRequests(node)}</b><span>个请求</span></div><div><b>{(node.event||[]).filter((e:any)=>e.script?.exec?.length).length}</b><span>段脚本</span></div></div></div>}
          {editorTab==='变量'&&<><p className="panel-caption">使用 {'{{变量名}}'} 引用。敏感值保存到系统钥匙串，导出时排除。</p>{tab.itemId&&<p className="panel-caption">集合严格模式会忽略文件夹变量。启用集合概览中的扩展模式后，文件夹变量作为临时变量优先于运行数据；不会改写集合或环境变量。</p>}<Rows variables rows={tab.doc.kind==='collection'?node.variable||[]:node.values||[]} onChange={rows=>edit(n=>{n[tab.doc.kind==='collection'?'variable':'values']=rows;})}/></>}
          {editorTab==='认证'&&<><AuthEditor auth={request?request.auth:node.auth} onChange={auth=>edit(n=>{if(n.request)n.request.auth=auth;else n.auth=auth;})}/>{(request?request.auth:node.auth)?.type==='oauth2'&&<OAuthPanel call={call} environments={state.environments} onStored={async (key,environmentId)=>{await refresh();setEnvironment(environmentId);edit(n=>{const auth=n.request?n.request.auth:n.auth;auth.oauth2=(auth.oauth2||[]).filter((v:any)=>v.key!=='accessToken').concat([{key:'accessToken',value:'{{'+key+'}}'}]);});}}/>}</>}
          {editorTab==='网络'&&<RequestNetwork value={node['x-codex-api-client']?.network||{}} defaults={{...state.defaults,...state.settings?.data}} upload={upload} onChange={network=>edit(n=>{n['x-codex-api-client']={...n['x-codex-api-client'],network};})}/>}
          {editorTab==='请求头'&&<Rows rows={request.header||[]} onChange={rows=>edit(n=>{n.request.header=rows;})}/>}
          {editorTab==='参数'&&<><p className="panel-caption">查询参数 · 支持重复参数和变量</p><Rows rows={queryRows(request)} onChange={rows=>edit(n=>{n.request._query=rows;n.request.url=buildUrl(rawUrl(n.request),rows);})}/></>}
          {editorTab==='请求体'&&<BodyEditor key={active} onIntrospect={introspectGraphql} request={request} edit={edit} theme={theme} upload={f=>safe(()=>upload(f))}/>}
          {editorTab==='脚本'&&<><div className="script-toolbar"><div className="segmented"><button className={scriptStage==='prerequest'?'active':''} onClick={()=>{setScriptStage('prerequest');scriptViews.current.set(active,'prerequest');}}>请求前</button><button className={scriptStage==='test'?'active':''} onClick={()=>{setScriptStage('test');scriptViews.current.set(active,'test');}}>响应后</button></div><button className="text-button" onClick={()=>edit(n=>setScript(n,scriptStage,scriptStage==='test'?'pm.test("状态为 200", () => {\n  pm.response.to.have.status(200);\n});':'// 在请求前设置变量或生成签名\npm.variables.set("timestamp", Date.now());'))}>插入示例</button></div><CodeEditor testId="script-editor" value={getScript(node,scriptStage)} onChange={value=>edit(n=>setScript(n,scriptStage,value))} theme={theme}/><p className="panel-caption">{scriptStage==='prerequest'?'请求前':'响应后'}按集合 → 外层文件夹 → 内层文件夹 → 请求执行。支持 pm.* 脚本和断言。</p></>}
        </div></section>
        {showResponse&&<><div className="horizontal-handle" hidden={!!paneView} role="separator" aria-label="调整请求与响应高度" onPointerDown={e=>resize(e,'split')}/>
        <section {...paneProps('response')}><div className="response-heading"><b>响应</b>{result&&<button className="text-button" title="报告隐藏已知敏感值" onClick={()=>safe(()=>exportReport(result.id))}>导出报告</button>}{selectedResponse&&<><span className={'status-code '+(selectedResponse.code>=400?'bad':'')}>{selectedResponse.code} {selectedResponse.status}</span><span>{Math.round(selectedResponse.time)} ms</span><span>{Math.round((selectedResponse.size?.body||0)/1024*10)/10} KB</span></>}{running&&<><span className="spinner"/><span>请求执行中</span><button className="text-button" onClick={()=>safe(()=>call('api_run_cancel',{runId:result.id}))}>取消</button></>}{result&&result.status!=='running'&&<small>{({completed:'运行完成',cancelled:'已取消',failed:'运行失败'} as any)[result.status]}</small>}{paneControls('response')}</div>
        {result?<><div className="response-tools"><nav>{['正文','响应头','Cookie','断言','日志','变量变化'].map(label=><button key={label} className={responseTab===label?'active':''} onClick={()=>setResponseTab(label)}>{label}{label==='断言'&&<small>{result.assertions.length}</small>}</button>)}</nav>{result.responses.length>1&&<select aria-label="选择响应" value={responseIndex} onChange={e=>setResponseIndex(Number(e.target.value))}>{result.responses.map((r:any,i:number)=><option key={i} value={i}>{i+1}. {r.name} · {r.code}</option>)}</select>}</div>
        {result.errors.length>0&&<div className="run-errors">{result.errors.map((e:any,i:number)=><p key={i}>{e.message}</p>)}</div>}
        <div className={"response-content"+(responseTab==='正文'?" response-body-content":"")}>{responseTab==='正文'&&<ResponsePreview key={(result.live&&!selectedResponse?.bodyRedacted?active:result.id)+':'+responseIndex} response={selectedResponse} onCopy={body=>safe(async()=>{
          setNotice('');
          if(await copyResponseText(body))setNotice('已复制响应');
          else {setManualCopyBody(body);setModal('copy-response');}
        })}/>}
        {responseTab==='响应头'&&<ReadTable rows={selectedResponse?.headers||[]}/>}{responseTab==='Cookie'&&<ReadTable rows={(selectedResponse?.cookies||[]).map((c:any)=>({key:c.name||c.key,value:c.value}))}/>}
        {responseTab==='断言'&&<div className="assertions">{!result.assertions.length&&<p className="muted">在响应后脚本中添加 pm.test() 查看断言结果。</p>}{result.assertions.map((a:any,i:number)=><div key={i} className={'assertion '+(a.error?'fail':'pass')}><span>{a.skipped?'跳过':a.error?'失败':'通过'}</span><b>{a.name}</b>{a.error&&<p>{a.error.message}</p>}</div>)}</div>}
        {responseTab==='日志'&&<div className="logs">{result.logs.map((l:any,i:number)=><pre key={i}><small>{l.level}</small> {l.messages.map((v:any)=>typeof v==='string'?v:stringify(v)).join(' ')}</pre>)}</div>}
        {responseTab==='变量变化'&&<ReadTable rows={(result.variableChanges||[]).map((v:any)=>({key:v.scope+'.'+v.key,value:stringify(v.before)+' → '+stringify(v.after)}))}/>}
        </div></>:<div className="response-empty"><span>↗</span><p>发送请求，查看响应</p><small>请求前脚本、响应后脚本与断言将在这里汇总。</small></div>}</section></>}
        </div></div>:!tab?<div className="welcome"><span className="welcome-icon"><BrandIcon/></span><div className="eyebrow">YOUR APIS. YOUR MACHINE.</div><h1>把接口调试，留在手边。</h1><p>组织请求，切换环境，用脚本连接每一步。<br/>从一个集合开始，或导入工作区备份与 Postman 请求。</p><div><button className="primary" onClick={()=>safe(newCollection)}>新建集合</button><button onClick={()=>setModal('import')}>导入备份 / Postman / cURL</button></div><div className="welcome-features"><span>◈ 本地保存</span><span>⌘ 脚本与断言</span><span>↗ Codex 对话操作</span></div></div>:null}
      </main>
    </div>
    {menu&&<TreeMenu target={menu.target} x={menu.x} y={menu.y} onClose={()=>setMenu(null)} onChoose={action=>chooseTree(action,menu.target)}/>}
    {modal==='copy-response'&&<Modal title="手动复制响应" wide onClose={()=>{setManualCopyBody('');setModal('');}}>
      <p>自动复制不可用。正文已选中，请按 ⌘C 或 Ctrl+C。</p>
      <textarea aria-label="完整响应正文" data-dialog-focus rows={12} readOnly spellCheck={false}
        value={manualCopyBody} onFocus={event=>event.currentTarget.select()}/>
    </Modal>}
    {modal==='rename'&&<Modal title="重命名" onClose={()=>setModal('')}><form onSubmit={e=>{e.preventDefault();safe(renameTarget);}}><label>名称<input aria-label="新名称" value={rename} onChange={e=>setRename(e.target.value)} autoFocus/></label><footer><button type="button" onClick={()=>setModal('')}>取消</button><button className="primary" disabled={!rename.trim()||changingStructure}>保存名称</button></footer></form></Modal>}
    {modal==='backup'&&<WorkspaceBackup context={{selectedEnvironment:environment,ui:{theme,sidebarOpen,responseTab}}} onClose={()=>setModal('')} onRestored={async()=>{setResults({});setHistoryResult(null);await preferenceWrites.current;preferencesHydrated.current=false;await refresh();}}/>}
    {modal==='import' &&<Modal title="导入请求" wide onClose={()=>{if(!transferBusy)setModal('');}}><p className="muted">选择工作区备份，一次导入集合、环境、全局变量及 API 脚本；也兼容 Postman Collection v2.1、环境 JSON、cURL、OpenAPI3/Swagger2 JSON/YAML 和 HAR。</p><textarea aria-label="导入内容" rows={8} disabled={transferBusy||importDone} value={importText} onChange={e=>setImportText(e.target.value)} placeholder="curl 'http://localhost:3000/users'"/><label className="file-picker">或选择导入文件<input aria-label="选择导入文件" type="file" disabled={transferBusy||importDone} accept=".json,.txt,.yaml,.yml,.har" onChange={e=>{const f=e.target.files?.[0];if(f)safe(async()=>{setImportFiles({});if(f.size>20*1024*1024)throw new Error('导入文件不能超过 20 MB');setImportText(await f.text());});}}/></label><label className="file-picker">补充 OpenAPI 本地依赖（不会自动读取磁盘或联网）<input aria-label="OpenAPI 本地依赖文件" type="file" multiple accept=".json,.yaml,.yml" disabled={transferBusy||importDone} onChange={e=>{const files=Array.from(e.target.files||[]);safe(()=>loadImportFiles(files));}}/></label><label className="file-picker">或选择依赖目录（相对路径以所选目录为根）<input aria-label="OpenAPI 依赖目录" type="file" {...({webkitdirectory:'',directory:''} as any)} disabled={transferBusy||importDone} onChange={e=>safe(()=>loadImportFiles(Array.from(e.target.files||[]),true))}/></label>{Object.keys(importFiles).length>0&&<><p>{Object.keys(importFiles).join('、')}</p><button onClick={()=>setImportFiles({})}>清空依赖文件</button></>}<ImportPreview text={importText} localFiles={importFiles}/>{importWarnings.length>0&&<div className="warning">已导入，但这些能力需要调整：{importWarnings.map(w=><p key={w}>{w}</p>)}</div>}<footer><button disabled={transferBusy} onClick={()=>setModal('')}>关闭</button><button className="primary" disabled={!importText.trim()||transferBusy||importDone} onClick={()=>safe(importNow)}>{transferBusy?'导入中…':importDone?'已导入':'确认导入'}</button></footer></Modal>}
    {modal==='runner'&&<Modal title={nodeOf(dialogTarget)?.request?'运行请求':dialogTarget?.itemId?'运行文件夹':'运行集合'} onClose={()=>setModal('')}><p>顺序运行 {titleOf(dialogTarget!)} 中的请求与脚本。</p><div className="form-grid"><label>迭代次数<input type="number" min={1} max={1000} value={runOptions.iterations} onChange={e=>setRunOptions({...runOptions,iterations:Number(e.target.value)})}/></label><label>请求间隔（毫秒）<input type="number" min={0} value={runOptions.delay} onChange={e=>setRunOptions({...runOptions,delay:Number(e.target.value)})}/></label></div><label className="checkbox"><input type="checkbox" checked={runOptions.stopOnFailure} onChange={e=>setRunOptions({...runOptions,stopOnFailure:e.target.checked})}/>断言失败或请求出错时停止</label><label>运行数据<select value={dataFormat} onChange={e=>setDataFormat(e.target.value)}><option value="json">JSON</option><option value="csv">CSV</option></select><textarea aria-label="运行数据" rows={5} value={dataText} placeholder="可选：JSON 对象数组或 CSV" onChange={e=>setDataText(e.target.value)}/></label><label className="file-picker">选择数据文件<input type="file" accept=".csv,.json" onChange={e=>{const f=e.target.files?.[0];if(f){setDataFormat(f.name.endsWith('.csv')?'csv':'json');f.text().then(setDataText);}}}/></label><footer><button onClick={()=>setModal('')}>取消</button><button className="primary" disabled={busy} onClick={()=>safe(()=>start(true,dialogTarget))}>开始运行</button></footer></Modal>}
    {modal==='history'&&<Modal title="历史运行结果" wide onClose={()=>setModal('')}><pre>{stringify(historyResult)}</pre><footer><button onClick={()=>safe(()=>exportReport(historyResult.id))}>导出报告</button></footer></Modal>}
    {modal==='export-workspace'&&<Modal title="导出工作区备份" onClose={()=>{if(!transferBusy)setModal('');}}><p>一次保存全部 {state.collections.length} 个集合、{state.environments.length} 个环境及全局变量。</p><p className="muted">包含文件夹结构、请求配置和各级请求前／响应后脚本。导出前会保存已有集合和环境的修改；临时请求须先手动保存到集合。</p><p className="muted">已标记的敏感变量仅保留名称。Cookie、运行历史、机器设置和本地附件文件不包含在备份中。</p><footer><button disabled={transferBusy} onClick={()=>setModal('')}>取消</button><button className="primary" disabled={transferBusy} onClick={()=>safe(exportAll)}>{transferBusy?'导出中…':'导出备份'}</button></footer></Modal>}
    {modal==='actions'&&<Modal title="更多操作" onClose={()=>setModal('')}><div className="action-list"><button onClick={()=>safe(()=>exportCurrent())}>导出 Postman 文件</button>{tab?.doc.kind==='collection'&&!tab.itemId&&<button onClick={()=>safe(()=>copyCollection())}>复制集合</button>}{tab?.doc.kind==='environment'&&<button onClick={()=>safe(async()=>{const doc=await save();if(!doc)return;const copied=await call<Doc>('api_document_duplicate',{kind:'environment',id:doc.id});await refresh();setModal('');open(copied);})}>复制环境</button>}{request&&<button onClick={()=>safe(()=>exportCurrent('curl'))}>导出 cURL</button>}{tab?.itemId&&<><button onClick={()=>safe(()=>treeAction('duplicate'))}>复制请求或文件夹</button><button onClick={()=>{setActionTarget(undefined);setMoveTarget('');setMovePosition(0);setModal('move');}}>移动或排序</button><button onClick={()=>{setActionTarget(undefined);setModal('runner');}}>{request?'请求运行选项':'文件夹运行选项'}</button></>}<button onClick={()=>ask('重新加载会丢弃此集合或环境所有标签的未保存修改。',()=>safe(reloadCurrent))}>重新加载当前内容</button><button className="danger-text" onClick={()=>ask('确认删除 '+titleOf(tab!)+'？',()=>safe(()=>tab?.itemId?treeAction('delete'):removeDoc()).then(()=>setModal('')))}>删除</button></div></Modal>}
    {modal==='save-draft'&&<Modal title="保存请求" onClose={()=>{if(!changingStructure)setModal('');}}>
      <form onSubmit={e=>{e.preventDefault();safe(saveDraft);}}>
        <label>目标集合<select aria-label="目标集合" value={draftDestination.collectionId} disabled={changingStructure} onChange={e=>setDraftDestination({...draftDestination,collectionId:e.target.value,parentId:''})}>
          {state.collections.map(doc=><option key={doc.id} value={doc.id}>{doc.data.info.name}</option>)}
          <option value="">新建集合</option>
        </select></label>
        {draftDestination.collectionId===''
          ?<label>集合名称<input aria-label="集合名称" value={draftDestination.name} disabled={changingStructure} onChange={e=>setDraftDestination({...draftDestination,name:e.target.value})}/></label>
          :<label>目标文件夹<select aria-label="目标文件夹" value={draftDestination.parentId} disabled={changingStructure} onChange={e=>setDraftDestination({...draftDestination,parentId:e.target.value})}>
            <option value="">集合根目录</option>
            {folders(state.collections.find(doc=>doc.id===draftDestination.collectionId)?.data||{}).map(folder=><option key={folder.id} value={folder.id}>{folder.path}</option>)}
          </select></label>}
        <footer><button type="button" disabled={changingStructure} onClick={()=>setModal('')}>取消</button><button className="primary" disabled={changingStructure||(draftDestination.collectionId===''&&!draftDestination.name.trim())}>确认保存</button></footer>
      </form>
    </Modal>}
    {modal==='move'&&<Modal title="移动或排序" onClose={()=>setModal('')}><label>目标文件夹<select aria-label="目标文件夹" value={moveTarget} onChange={e=>setMoveTarget(e.target.value)}><option value="">集合根目录</option>{folders((dialogTarget!).doc.data).filter((f:any)=>f.id!==dialogTarget?.itemId&&!findItem(nodeOf(dialogTarget),f.id)).map((f:any)=><option key={f.id} value={f.id}>{f.path}</option>)}</select></label><label>插入位置（从 0 开始）<input type="number" min={0} value={movePosition} onChange={e=>setMovePosition(Number(e.target.value))}/></label><footer><button className="primary" onClick={()=>safe(()=>treeAction('move',dialogTarget))}>确认移动</button></footer></Modal>}
    {modal==='settings'&&<SettingsPanel value={settingsText} onChange={setSettingsText} theme={theme} onClose={()=>setModal('')} onCookies={()=>{setModal('cookies');}} onSave={data=>safe(async()=>{await call('api_document_put',{kind:'settings',id:'default',revision:settingsRevision,data});await refresh();setModal('');setNotice('设置已保存');})}/>}
    {modal==='cookies'&&<CookieManager document={state.cookies} onClose={()=>setModal('')} onSaved={refresh}/>}
    {confirm&&<Modal title="确认操作" onClose={()=>setConfirm(null)}><p>{confirm.text}</p><footer><button onClick={()=>setConfirm(null)}>保留内容</button><button className="primary" onClick={()=>{const action=confirm.action;setConfirm(null);action();}}>确认</button></footer></Modal>}
    {(modal||popup)&&error&&<div className="modal-error" role="alert">{error}<button onClick={()=>setError('')}>×</button></div>}
  </div>;
}
function ReadTable({rows}:{rows:any[]}){return <table className="read-table"><thead><tr><th>名称</th><th>值</th></tr></thead><tbody>{rows.map((v,i)=><tr key={i}><td>{v.key}</td><td>{typeof v.value==='string'?v.value:stringify(v.value)}</td></tr>)}</tbody></table>;}
function getScript(node:any,stage:string){return (node?.event||[]).filter((e:any)=>e.listen===stage).map((e:any)=>[].concat(e.script?.exec||[]).join('\n')).join('\n');}
function setScript(node:any,stage:string,value:string){node.event=(node.event||[]).filter((e:any)=>e.listen!==stage);node.event.push({listen:stage,script:{type:'text/javascript',exec:value.split('\n')}});}
function countRequests(node:any):number{return (node.item||[]).reduce((n:number,i:any)=>n+(i.item?countRequests(i):1),0);}
function folders(root:any,path:string[]=[]):any[]{return (root.item||[]).flatMap((n:any)=>n.item?[{id:n.id,path:[...path,n.name].join(' / ')},...folders(n,[...path,n.name])]:[]);}
function queryRows(r:any):Row[]{if(r._query)return r._query;if(typeof r.url==='object'&&r.url.query)return r.url.query;const query=rawUrl(r).split('?')[1]?.split('#')[0]||'';return [...new URLSearchParams(query)].map(([key,value])=>({key,value}));}
function buildUrl(raw:string,rows:Row[]){const base=raw.split('?')[0].split('#')[0],hash=raw.includes('#')?'#'+raw.split('#').slice(1).join('#'):'';const enc=(s:string)=>encodeURIComponent(s).replaceAll('%7B','{').replaceAll('%7D','}');const query=rows.filter(r=>!r.disabled&&r.key).map(r=>enc(r.key)+'='+enc(r.value||'')).join('&');return base+(query?'?'+query:'')+hash;}
function BodyEditor({request,edit,theme,upload,onIntrospect}:{onIntrospect:()=>Promise<any>,request:any,edit:(fn:(n:any)=>void)=>void,theme:string,upload:(f:File)=>Promise<any>}){
  const body=request.body||{mode:'none'},mode=body.mode==='raw'?body.options?.raw?.language||'text':body.mode;
  return <><div className="body-mode"><label>请求体类型<select aria-label="请求体类型" value={mode} onChange={e=>edit(n=>{const type=e.target.value,previous=n.request.body||{};n.request.body=['json','text','xml'].includes(type)?{...previous,mode:'raw',raw:previous.raw||'',options:{...previous.options,raw:{...previous.options?.raw,language:type}}}:['urlencoded','formdata'].includes(type)?{...previous,mode:type,[type]:previous[type]||[]}:{...previous,mode:type,...(type==='file'?{file:previous.file||{src:''}}:{})};n.request.body.disabled=type==='none';if(type==='graphql'){n.request.body.graphql=previous.graphql||{query:'',variables:'{}',operationName:''};if(n.request.method==='GET')n.request.method='POST';}})}><option value="none">无</option><option value="json">JSON</option><option value="text">文本</option><option value="xml">XML</option><option value="graphql">GraphQL</option><option value="urlencoded">x-www-form-urlencoded</option><option value="formdata">multipart/form-data</option><option value="file">二进制文件</option></select></label></div>
  {body.mode==='graphql'&&<GraphqlEditor value={body.graphql||{}} theme={theme} onIntrospect={onIntrospect} onChange={value=>edit(n=>{n.request.body.graphql=value;})}/>}
  {body.mode==='raw'&&<CodeEditor value={body.raw||''} onChange={value=>edit(n=>{n.request.body.raw=value;})} language={mode==='json'?'json':'text'} theme={theme}/>}
  {['formdata','urlencoded'].includes(body.mode)&&<Rows rows={body[body.mode]||[]} files={body.mode==='formdata'} onUpload={upload} onUploaded={(id,path)=>edit(n=>{const row=n.request.body?.formdata?.find((r:Row)=>r.id===id);if(row?.type==='file')row.src=path;})} onChange={rows=>edit(n=>{if(n.request.body.mode===body.mode)n.request.body[body.mode]=rows;})}/>}
  {body.mode==='file'&&<label className="file-picker large">{body.file?.src?.split('/').at(-1)||'选择二进制文件'}<input type="file" aria-label="二进制文件" onChange={async e=>{const f=e.target.files?.[0];if(f){const path=await upload(f);if(path)edit(n=>{if(n.request.body.mode==='file')n.request.body.file={src:path};});}}}/></label>}
  {body.mode==='none'&&<p className="muted">此请求不包含请求体。</p>}</>;
}
createRoot(document.getElementById('root')!).render(<App/>);
