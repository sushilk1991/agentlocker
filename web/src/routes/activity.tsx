import { useEffect, useRef } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, Ellipsis, History } from 'lucide-react';
import { useSession } from '../lib/session';
import { visibleText } from '../lib/review';
import { saveDownload, useOwnerTask } from '../lib/management';
import { Button } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { ActivityFeed, useActivityRefresh } from '../components/activity-feed';

const actions = [
 ['read','Read'], ['write','Write'], ['list','List'], ['search','Search'], ['delete','Delete'],
 ['denied','Denied'], ['changes','All changes'], ['approvals','Approvals'],
];

export default function Activity() {
 const {api} = useSession(), task = useOwnerTask(), [params, setParams] = useSearchParams();
 const agent = params.get('agent') ?? '', action = params.get('action') ?? '', prefix = params.get('prefix') ?? '';
 const filter = new URLSearchParams({feed:'true'});
 if (agent) filter.set('agent_id', agent);
 if (action) filter.set('action', action);
 if (prefix) filter.set('prefix', prefix);
 const applied = filter.toString();
 const audit = new URLSearchParams(filter); audit.delete('feed');
 const agents = useQuery({queryKey: ['agents'], queryFn: ({signal}) => api.agents(signal)});
 const list = useInfiniteQuery({queryKey: ['activity', applied], initialPageParam: null as number | null,
  queryFn: ({signal, pageParam}) => api.audit(applied, pageParam, signal), getNextPageParam: page => page.next_cursor ?? undefined});
 useActivityRefresh(agent);
 const menu = useRef<HTMLDetailsElement>(null), folder = useRef<HTMLInputElement>(null);
 useEffect(() => {
  function key(event: KeyboardEvent) {
   if (document.querySelector('[role=dialog]') || event.ctrlKey || event.metaKey || event.altKey) return;
   if (event.key === 'Escape' && menu.current?.open) {
    menu.current.open = false; menu.current.querySelector('summary')?.focus();
   }
   if (event.key.toLowerCase() === 'f' && !(event.target as HTMLElement).closest('input,select,textarea,[contenteditable]')) {
    event.preventDefault(); folder.current?.focus();
   }
  }
  function outside(event: PointerEvent) {
   if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
  }
  document.addEventListener('keydown', key); document.addEventListener('pointerdown', outside);
  return () => {document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', outside);};
 }, []);
 function apply(field: string, value: string) {
  const next = new URLSearchParams(params);
  if (value) next.set(field, value); else next.delete(field);
  setParams(next);
 }
 const events = list.data?.pages.flatMap(page => page.events) ?? [];
 return <section className="activity-page" aria-label="Locker activity">
  <div className="activity-toolbar">
   <select aria-label="Agent" value={agent} onChange={e => apply('agent',e.target.value)}>
    <option value="">All agents</option>
    {agents.data?.agents.map(item => <option value={item.id} key={item.id}>{visibleText(item.name)}</option>)}
    {agent && !agents.data?.agents.some(item => item.id === agent) && <option value={agent}>Selected agent</option>}
   </select>
   <select aria-label="Action" value={action} onChange={e => apply('action',e.target.value)}>
    <option value="">All actions</option>{actions.map(([value,title]) => <option key={value} value={value}>{title}</option>)}
   </select>
   <form onSubmit={e => {e.preventDefault(); apply('prefix',folder.current!.value);}}>
    <input ref={folder} key={prefix} aria-label="Folder prefix" defaultValue={prefix} placeholder="Folder, e.g. /projects/" spellCheck={false} />
    <Button variant="ghost" aria-label="Filter by folder"><ArrowRight size={16} /></Button>
   </form>
   <details className="activity-menu" ref={menu}>
    <summary aria-label="Activity options"><Ellipsis size={20} /></summary>
    <div>
     <Link to="/approvals">Approvals</Link>
     <Link to={'/audit?' + audit}>Audit log</Link>
     {(['jsonl','csv'] as const).map(format => <button key={format} disabled={task.busy} onClick={() => void task.run(async () => {
      const blob = await api.exportAudit(applied, format);
      if (api.active) saveDownload(blob, 'agent-locker-activity.' + format);
     })}>Export {format.toUpperCase()}</button>)}
    </div>
   </details>
  </div>
  {(agent || action || prefix) && <Button variant="ghost" onClick={() => setParams({})}>Clear filters</Button>}
  {agents.error && <p role="alert" className="warning">{visibleText(agents.error.message)} <Button variant="outline" onClick={() => void agents.refetch()}>Reload agents</Button></p>}
  {task.error && <p role="alert" className="warning">{task.error}</p>}
  {list.error && <p role="alert" className="warning">{visibleText(list.error.message)} <Button variant="outline" onClick={() => void list.refetch()}>Reload activity</Button></p>}
  {list.isPending && <Skeleton />}
  {list.data && !events.length && <div className="empty"><History size={24} />
   {agent || action || prefix ? <h2>No matching activity.</h2> : <><h2>Nothing yet</h2><p>Every read, change and refused request from your agents will be listed here.</p></>}
  </div>}
  <ActivityFeed key={applied} events={events} />
  {list.hasNextPage && <Button variant="outline" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Older activity</Button>}
 </section>;
}
