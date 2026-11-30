import {Fragment,memo,useLayoutEffect,useMemo,useRef,useState,useId,type ReactNode} from 'react';
import {json,jsonLanguage} from '@codemirror/lang-json';
import {syntaxHighlighting} from '@codemirror/language';
import {EditorState,StateEffect,StateField} from '@codemirror/state';
import {Decoration,EditorView,ViewPlugin,type DecorationSet,type ViewUpdate} from '@codemirror/view';
import {classHighlighter,highlightTree} from '@lezer/highlight';

export type VariableValue={value:string,source:string};
export function UrlInput({value,onChange,variables}:{value:string,onChange:(value:string)=>void,variables:Map<string,VariableValue>}){
  const input=useRef<HTMLInputElement>(null),text=useRef<HTMLSpanElement>(null),tooltipId=useId();
  const [hovered,setHovered]=useState<string|null>(null);
  const syncScroll=()=>{if(text.current&&input.current)text.current.style.transform=`translateX(${-input.current.scrollLeft}px)`;};
  useLayoutEffect(()=>{syncScroll();setHovered(null);},[value]);
  const showAtCaret=()=>{
    const position=input.current?.selectionStart??-1;
    const match=Array.from(value.matchAll(/\{\{([^{}\r\n]+)\}\}/g)).find(m=>position>=m.index!&&position<=m.index!+m[0].length);
    setHovered(match?.[1]??null);
  };
  const current=hovered===null?undefined:variables.get(hovered);
  return <div className="url-input">
    <div className="url-input-highlight" aria-hidden="true"><span ref={text}>{value.split(/(\{\{[^{}\r\n]+\}\})/g).map((part,index)=>index%2?<span data-variable={part.slice(2,-2)} className={'url-variable '+(variables.has(part.slice(2,-2))?'is-resolved':'is-unresolved')} key={index}>{part}</span>:part)}</span></div>
    <input ref={input} aria-label="URL" aria-describedby={hovered!==null?tooltipId:undefined} spellCheck={false} placeholder="输入 URL，例如 {{baseUrl}}/users" value={value}
      onScroll={()=>{syncScroll();setHovered(null);}} onChange={event=>onChange(event.target.value)}
      onMouseMove={event=>{
        const hit=Array.from(text.current?.querySelectorAll<HTMLElement>('[data-variable]')||[]).find(element=>{const rect=element.getBoundingClientRect();return event.clientX>=rect.left&&event.clientX<=rect.right&&event.clientY>=rect.top&&event.clientY<=rect.bottom;});
        setHovered(hit?.dataset.variable??null);
      }} onMouseLeave={()=>setHovered(null)} onBlur={()=>setHovered(null)} onFocus={showAtCaret} onClick={showAtCaret}
      onKeyUp={event=>{if(event.key==='Escape')setHovered(null);else showAtCaret();}}/>
    {hovered!==null&&<div className="variable-tooltip" id={tooltipId} role="tooltip"><b>{'{{'+hovered+'}}'}</b><small>{current?.source||'未设置'}</small><span>{current?(current.value===''?'（空字符串）':current.value):'当前作用域未设置此变量'}</span></div>}
  </div>;
}

export type ResponseSearch={offsets:number[],length:number,index:number};
type ResponseBodyProps={value:string,search:ResponseSearch,isJSON:boolean};

export const ResponseBody=memo(function ResponseBody(props:ResponseBodyProps){
  // Keep the native text view for short responses and limit DOM work on large or dense ones.
  const large=props.value.length>32_768||props.search.offsets.length>1_000;
  return large?<LargeResponseBody key={String(props.isJSON)} {...props}/>:<TextResponseBody {...props}/>;
});

function TextResponseBody({value,search,isJSON}:ResponseBodyProps){
  const body=useRef<HTMLPreElement>(null);
  const active=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const pane=body.current,match=active.current;
    if(pane&&match){
      const paneRect=pane.getBoundingClientRect(),matchRect=match.getBoundingClientRect();
      pane.scrollTop+=matchRect.top-paneRect.top-(pane.clientHeight-matchRect.height)/2;
    }
  },[search]);

  const tokens=useMemo(()=>{
    const ranges:{from:number,to:number,className:string}[]=[];
    if(isJSON)highlightTree(jsonLanguage.parser.parse(value),classHighlighter,(from,to,className)=>ranges.push({from,to,className}));
    return ranges;
  },[value,isJSON]);
  let tokenIndex=0;
  const renderRange=(from:number,to:number)=>{
    const nodes:ReactNode[]=[];let position=from;
    for(let index=tokenIndex;index<tokens.length;index++){
      const token=tokens[index];
      if(token.to<=from){tokenIndex=index+1;continue;}
      tokenIndex=index;
      if(token.from>=to)break;
      const start=Math.max(from,token.from),end=Math.min(to,token.to);
      if(start>position)nodes.push(value.slice(position,start));
      nodes.push(<span className={token.className} key={start}>{value.slice(start,end)}</span>);
      position=end;
    }
    if(position<to)nodes.push(value.slice(position,to));
    return nodes;
  };
  let offset=0;
  return <pre ref={body} className="response-body" data-testid="response-body">
    {search.offsets.map((from,index)=>{
      const before=renderRange(offset,from);
      offset=from+search.length;
      const current=index===search.index;
      return <Fragment key={from}>{before}<mark ref={current?active:undefined} aria-current={current||undefined} style={current?{outline:'1px solid var(--accent)'}:undefined}>{renderRange(from,offset)}</mark></Fragment>;
    })}
    {value?renderRange(offset,value.length):'等待响应…'}
  </pre>;
}

const setResponseSearch=StateEffect.define<ResponseSearch>();
const responseSearchField=StateField.define<ResponseSearch>({
  create:()=>({offsets:[],length:0,index:0}),
  update(search,transaction){
    for(const effect of transaction.effects){
      if(effect.is(setResponseSearch))return effect.value;
    }
    return search;
  }
});
const matchMark=Decoration.mark({class:'cm-response-match'});
const currentMatchMark=Decoration.mark({class:'cm-response-match cm-response-current-match'});

function firstMatchAtOrAfter(offsets:number[],position:number){
  let lo=0,hi=offsets.length;
  while(lo<hi){
    const middle=Math.floor((lo+hi)/2);
    if(offsets[middle]<position)lo=middle+1;
    else hi=middle;
  }
  return lo;
}

function visibleMatches(view:EditorView){
  const {offsets,length,index}=view.state.field(responseSearchField);
  const marks=[];
  for(const visible of view.visibleRanges){
    const first=firstMatchAtOrAfter(offsets,visible.from-length+1);
    for(let i=first;i<offsets.length&&offsets[i]<visible.to;i++){
      const mark=i===index?currentMatchMark:matchMark;
      marks.push(mark.range(Math.max(offsets[i],visible.from),Math.min(offsets[i]+length,visible.to)));
    }
  }
  return Decoration.set(marks);
}

const searchHighlights=ViewPlugin.fromClass(class {
  decorations:DecorationSet;
  constructor(view:EditorView){this.decorations=visibleMatches(view);}
  update(update:ViewUpdate){
    if(update.docChanged||update.viewportChanged||update.startState.field(responseSearchField)!==update.state.field(responseSearchField)){
      this.decorations=visibleMatches(update.view);
    }
  }
},{decorations:plugin=>plugin.decorations});

const responseViewerTheme=EditorView.theme({
  '&.cm-editor':{height:'100%',minHeight:'0',maxHeight:'none',fontFamily:'ui-monospace,SFMono-Regular,monospace',fontSize:'12px',lineHeight:'1.8'},
  '.cm-scroller':{fontFamily:'inherit',lineHeight:'inherit'},
  '.cm-content':{padding:'0 0 16px'},
  '.cm-line':{padding:'0'},
  '.cm-response-match':{backgroundColor:'var(--accent-soft)'},
  '.cm-response-current-match':{outline:'1px solid var(--accent)'}
});

function LargeResponseBody({value,search,isJSON}:ResponseBodyProps){
  const host=useRef<HTMLDivElement>(null);
  const editor=useRef<EditorView|null>(null);
  const previousValue=useRef('');
  useLayoutEffect(()=>{
    const view=new EditorView({
      parent:host.current!,
      extensions:[
        EditorState.readOnly.of(true),
        EditorState.lineSeparator.of('\n'),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({'aria-label':'响应正文'}),
        EditorView.lineWrapping,
        responseViewerTheme,
        responseSearchField,
        searchHighlights,
        ...(isJSON?[json(),syntaxHighlighting(classHighlighter)]:[])
      ]
    });
    editor.current=view;
    previousValue.current='';
    return ()=>{view.destroy();editor.current=null;};
  },[isJSON]);
  useLayoutEffect(()=>{
    const view=editor.current!;
    const changes=value===previousValue.current?undefined:{from:0,to:view.state.doc.length,insert:value};
    previousValue.current=value;
    const effects:StateEffect<unknown>[]=[setResponseSearch.of(search)];
    const position=search.offsets[search.index];
    if(position!==undefined)effects.push(EditorView.scrollIntoView(position,{y:'center'}));
    view.dispatch({changes,effects});
  },[value,search]);

  return <div ref={host} className="response-body" data-testid="response-body" style={{overflow:'hidden',paddingBottom:0}}/>;
}
