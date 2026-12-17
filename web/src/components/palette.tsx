import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ArrowDown, ArrowUp, Bot, CornerDownLeft, FileText, Search, SlidersHorizontal, Zap } from 'lucide-react';
import { useSession } from '../lib/session';
import { disableAgent } from '../lib/disable-agent';
import { toast } from 'sonner';
import type { SearchHit, Agent } from '../lib/api';
import { visibleText } from '../lib/review';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import './palette.css';

type Result = {group: 'Files'|'Agents'|'Commands'; label: string; url: string; file?: SearchHit; disable?: Agent};
function Snippet({file}: {file: SearchHit}) {
 const text = file.snippet ?? '', parts:ReactNode[] = [];
 // Keep the match in view even if the FTS excerpt starts with a long word.
 let offset = Math.max(0, (file.highlights?.[0]?.[0] ?? 0)-24);
 if (offset>0 && text!==file.path) {
  if (/[\uDC00-\uDFFF]/.test(text[offset]))offset--;
  parts.push('…');
 } else offset=0;
 for (const [start,end] of file.highlights ?? []) {
  parts.push(visibleText(text.slice(offset,start)), <mark key={start}>{visibleText(text.slice(start,end))}</mark>);
  offset = end;
 }
 return <bdi>{parts}{visibleText(text.slice(offset))}</bdi>;
}

export default function Palette({close}: {close: () => void}) {
 const {api} = useSession(), navigate = useNavigate(), client = useQueryClient();
 const input = useRef<HTMLInputElement>(null);
 const [value,setValue] = useState(''), [index,setIndex] = useState(0);
 const [expanded,setExpanded] = useState(false);
 const [filters,setFilters] = useState({agent:'',type:'',change:'',prefix:'',from:'',to:''});
 const query = value.trim(), filtered = Object.values(filters).some(Boolean);
 const params = new URLSearchParams({limit:query||filtered?'8':'5'});
 const share = /^(share|lock)\s+/i.exec(query);
 const term = query.slice(share?.[0].length ?? 0);
 if (term) params.set('q',term);
 for (const [key,val] of Object.entries(filters)) {
  if (!val) continue;
  if (key==='from' || key==='to') params.set(key,String(new Date(val+(key==='from'?'T00:00:00':'T23:59:59.999')).getTime()));
  else params.set(key,val);
 }
 const request = params.toString();
 const [debounced,setDebounced] = useState(request);
 useEffect(() => {
  const timer = setTimeout(() => setDebounced(request),140);
  return () => clearTimeout(timer);
 },[request]);
 const agents = useQuery({queryKey:['agents'],queryFn:({signal})=>api.agents(signal)});
 const valid = !term || /[\p{L}\p{N}]/u.test(term);
 const results = useQuery({queryKey:['search',debounced],enabled:valid && request===debounced,gcTime:0,
  queryFn:({signal})=>api.search(debounced,signal)});
 const loading = request!==debounced || (valid && results.isPending);
 const options:Result[] = [];
 if (!loading && valid) {
  for (const file of results.data?.files ?? []) {
   const label = file.path.split('/').pop()!;
   options.push({group:share?'Commands':'Files',label:share?(share[1].toLowerCase()==='lock'?'Lock ':'Share ')+label:label,
    url:'/files?'+new URLSearchParams({open:file.path,...(share?{share:'1'}:{})}),file});
  }
 }
 if (query && !filtered && !loading) {
  const matches = (name:string) => name.toLowerCase().includes(query.toLowerCase());
  for(const agent of agents.data?.agents ?? []) {
   if(options.length>=8)break;
   if(matches(agent.name)) options.push({group:'Agents',label:agent.name,url:'/agents/'+agent.id});
  }
  if(/^turn off/i.test(query))for(const agent of agents.data?.agents ?? []) {
   if(options.length>=8)break;
   const label = 'Turn off '+agent.name;
   if(agent.status==='enabled' && matches(label)) options.push({group:'Commands',label,url:'/agents/'+agent.id,disable:agent});
  }
  for(const [label,url] of [['Connect agent','/agents?connect=1'],['Open activity','/activity'],['Review requests','/approvals'],['Open settings','/settings']]) {
   if(options.length<8 && matches(label))options.push({group:'Commands',label,url});
  }
 }
 const selected = Math.min(index,options.length-1);
 useEffect(() => {document.getElementById('hit-'+selected)?.scrollIntoView({block:'nearest'});},[selected,debounced]);
 function open(option:Result, sharing=false) {
  close();
  if(option.disable)void disableAgent(api,client,option.disable).catch(error=>{
   if(api.active)toast.error(visibleText(error instanceof Error?error.message:'Could not disable agent.'));
  });
  navigate(option.url+(sharing && option.group==='Files'?'&share=1':''));
 }
 function keyDown(event:KeyboardEvent<HTMLInputElement>) {
  if (event.nativeEvent.isComposing || !options.length) return;
  const step = event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0;
  if(step) {event.preventDefault();setIndex((selected+step+options.length)%options.length);}
  if(event.key==='Enter') {event.preventDefault();open(options[selected],event.metaKey||event.ctrlKey);}
  if(event.key==='Tab' && !event.shiftKey) {
   const next = options.findIndex((o,i)=>i>selected && o.group!==options[selected].group);
   if(next!==-1) {event.preventDefault();setIndex(next);}
  }
 }
 function filter(key:keyof typeof filters,val:string) {
  setIndex(0);setFilters(current=>({...current,[key]:val}));
 }
 return <Dialog open onOpenChange={on=>{if(!on)close();}}>
  <DialogContent className="palette" onOpenAutoFocus={e=>{e.preventDefault();input.current?.focus();}}>
   <DialogTitle className="sr-only">Search locker</DialogTitle>
   <DialogDescription className="sr-only">Use the arrow keys to select a result and Enter to open it.</DialogDescription>
   <div className="palette-input">
    <Search size={20} />
    <input ref={input} role="combobox" aria-label="Search locker" aria-controls="search-results" aria-expanded="true"
     aria-autocomplete="list" aria-activedescendant={selected>=0?'hit-'+selected:undefined}
     autoComplete="off" maxLength={128} placeholder="Search files, agents or commands" spellCheck={false}
     value={value} onChange={e=>{setValue(e.target.value);setIndex(0);}} onKeyDown={keyDown} />
   </div>
   <div className="palette-filters">
    <select aria-label="Filter by agent" value={filters.agent} onChange={e=>filter('agent',e.target.value)}>
     <option value="">Agent</option>{agents.data?.agents.map(a=><option key={a.id} value={a.id}>{visibleText(a.name)}</option>)}
    </select>
    <select aria-label="File type" value={filters.type} onChange={e=>filter('type',e.target.value)}>
     <option value="">Type</option>{['md','txt','pdf','csv','json','docx','png','jpg'].map(type=><option value={type} key={type}>{type.toUpperCase()}</option>)}
    </select>
    <select aria-label="Write kind" value={filters.change} onChange={e=>filter('change',e.target.value)}>
     <option value="">Change</option><option value="created">Created</option><option value="edited">Edited</option>
    </select>
    <button aria-label="Folder and date filters" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}><SlidersHorizontal size={16}/></button>
    {filtered && <button onClick={()=>{setFilters({agent:'',type:'',change:'',prefix:'',from:'',to:''});setIndex(0);input.current?.focus();}}>Clear</button>}
   </div>
   {expanded && <div className="palette-more">
    <label>Folder<input placeholder="/projects/" value={filters.prefix} onChange={e=>filter('prefix',e.target.value)} /></label>
    <label>From<input type="date" value={filters.from} onChange={e=>filter('from',e.target.value)}/></label>
    <label>Through<input type="date" value={filters.to} onChange={e=>filter('to',e.target.value)}/></label>
   </div>}
   {!expanded && (filters.prefix || filters.from || filters.to) && <button className="applied-filters" onClick={()=>setExpanded(true)}>
    {[filters.prefix,filters.from && 'From '+filters.from,filters.to && 'Through '+filters.to].filter(Boolean).map(visibleText).join(' · ')}
   </button>}
   <div className="palette-body">
    {loading && <div className="palette-message" role="status">Searching…</div>}
    {!loading && valid && results.error && <div className="palette-message" role="alert">{visibleText(results.error.message)}</div>}
    {!loading && !options.length && !results.error && <div className="palette-message" role="status">
     {query?'No matches for “'+visibleText(query)+'”.':filtered?'No files match these filters.':'No files yet.'}
    </div>}
    <div role="listbox" id="search-results" aria-label="Results">
     {options.map((option,i)=>{
      const {file,group,label} = option, Icon = group==='Files'?FileText:group==='Agents'?Bot:Zap;
      return <div key={group+option.url} role="presentation">
       {options[i-1]?.group!==group && <h3>{group==='Files' && !query && !filtered?'Recent files':group}</h3>}
       <button id={'hit-'+i} aria-selected={selected===i} role="option" tabIndex={-1} onPointerMove={()=>setIndex(i)} onClick={()=>open(option)}>
        <Icon size={16} /><span><strong><bdi>{visibleText(label)}</bdi></strong>
         {file && <span className="palette-path">{file.snippet===file.path?<Snippet file={file}/>:<bdi>{visibleText(file.path)}</bdi>}</span>}
         {file?.snippet && file.snippet!==file.path && <span className="palette-snippet"><Snippet file={file} /></span>}
        </span>{selected===i && <CornerDownLeft size={16} />}
       </button>
      </div>;
     })}
    </div>
    {!query && !filtered && <p className="palette-hint">Search names and text in Markdown, text files and PDFs.</p>}
   </div>
   <div className="palette-footer"><span><ArrowUp size={14}/><ArrowDown size={14}/> Navigate</span>
    <span><CornerDownLeft size={14}/> Open</span>{options[selected]?.group==='Files' && <span><kbd>⌘ ↵</kbd> Share</span>}
   </div>
  </DialogContent>
 </Dialog>;
}
