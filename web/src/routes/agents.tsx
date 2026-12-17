import { useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Users, Plus, Copy, KeyRound, Bot, CheckCircle2, CircleOff, Power, FileText, Folder, Ban, ArrowLeft, ChevronRight, Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import type { Agent } from '../lib/api';
import { useSession } from '../lib/session';
import { visibleText } from '../lib/review';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Skeleton } from '../components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { GrantEditor } from '../components/grant-editor';
import { Share } from '../components/share';
import { ActivityFeed, ago, useActivityRefresh } from '../components/activity-feed';
import { stamp } from '../lib/management';

export default function Agents() {
 const {id} = useParams();
 const {api} = useSession(), client = useQueryClient();
 const list = useQuery({queryKey: ['agents'], queryFn: ({signal}) => api.agents(signal)});
 const [creating, setCreating] = useState(false), [selected, setSelected] = useState<string>();
 const [busy, setBusy] = useState(false), [error, setError] = useState('');
 async function create(event: FormEvent<HTMLFormElement>) {
  event.preventDefault(); if (busy) return;
  const form = new FormData(event.currentTarget); setBusy(true); setError('');
  try {
   const agent = await api.createAgent(String(form.get('name')), String(form.get('description')));
   if (!api.active) return;
   await client.invalidateQueries({queryKey: ['agents']});
   setCreating(false); setSelected(agent.id); toast.success('Agent created disabled. Review grants and a task token before enabling it.');
  } catch (error) {if (api.active) setError(visibleText(error instanceof Error ? error.message : 'Could not create agent.'));}
  finally {if (api.active) setBusy(false);}
 }
 const agent = list.data?.agents.find(item => item.id === selected);
 if (id) {
  const active = list.data?.agents.find(item => item.id === id);
  return <>
   <Link className="profile-back" to="/agents"><ArrowLeft size={16} />All agents</Link>
   {list.isPending && <Skeleton />}
   {list.error && <p role="alert" className="warning">{visibleText(list.error.message)} <Button variant="outline" onClick={() => void list.refetch()}>Reload agents</Button></p>}
   {list.data && !active && <p role="alert">This agent could not be found.</p>}
   {active && <div className="agent-columns">
    <aside aria-label="All agents" className="agent-picker">{list.data!.agents.map(item =>
     <Link key={item.id} to={'/agents/' + item.id} aria-current={item.id === active.id ? 'page' : undefined}>
      <Bot size={16} /><span><strong><bdi>{visibleText(item.name)}</bdi></strong><span>{item.last_seen ? 'Last seen ' + ago(item.last_seen) : 'No requests yet'}</span></span>
      <span className="agent-state">{item.status === 'enabled' ? <CheckCircle2 size={16} /> : <CircleOff size={16} />}{item.status}</span>
     </Link>)}</aside>
    <AgentProfile key={active.id} agent={active} />
   </div>}
  </>;
 }
 return <>
  <div className="queue-heading agents-heading"><p>Give each agent its own login. New agents start disabled with no access.</p><Button onClick={() => {setError(''); setCreating(true);}}><Plus size={16} />Create agent</Button></div>
  {list.isPending && <Skeleton />}
  {list.error && <p role="alert" className="warning">{visibleText(list.error.message)} <Button variant="outline" onClick={() => void list.refetch()}>Reload agents</Button></p>}
  {list.data?.agents.length === 0 && <section className="panel empty"><span className="empty-icon"><Users size={30} /></span><h2>No agents yet</h2><p>Create an agent, add narrow grants, and issue a short task token.</p></section>}
  {!!list.data?.agents.length && <section className="panel table-panel agents-table"><Table><TableHeader><TableRow><TableHead>Agent</TableHead><TableHead>Status</TableHead><TableHead>Task tokens</TableHead><TableHead>Access</TableHead></TableRow></TableHeader><TableBody>{list.data.agents.map(item => <TableRow key={item.id}>
   <TableCell><Link to={'/agents/' + item.id} className="text-link"><strong><bdi>{visibleText(item.name)}</bdi></strong></Link><p>{visibleText(item.description || 'No description')}</p><small>Agent ID: {item.id}</small></TableCell>
   <TableCell><span className="mobile-cell-label">Status</span><Badge variant={item.status === 'enabled' ? 'default' : item.status === 'revoked' ? 'destructive' : 'secondary'}>{item.status}</Badge></TableCell>
   <TableCell><span className="mobile-cell-label">Task tokens</span>{item.tokens.filter(token => !token.revoked_at && token.expires_at > Date.now()).length} active</TableCell>
   <TableCell><Button variant="outline" onClick={() => setSelected(item.id)}>Manage {visibleText(item.name)}</Button></TableCell>
  </TableRow>)}</TableBody></Table></section>}
  {creating && <Dialog open onOpenChange={open => {if (!busy) setCreating(open);}}><DialogContent busy={busy}><DialogTitle>Create agent</DialogTitle><DialogDescription>Start with no access. Add grants and a task token, then review before enabling.</DialogDescription><form onSubmit={create}>
   <label htmlFor="agent-name">Agent name</label><input id="agent-name" name="name" required maxLength={100} autoComplete="off" />
   <label htmlFor="agent-description">Description (optional)</label><input id="agent-description" name="description" maxLength={1000} />
   {error && <p role="alert" className="warning">{error}</p>}<div className="actions"><Button disabled={busy}>Create agent</Button></div>
  </form></DialogContent></Dialog>}
  {agent && <ManageAgent key={agent.id} agent={agent} onClose={() => setSelected(undefined)} />}
 </>;
}

function ManageAgent({agent, onClose}: {agent: Agent; onClose: () => void}) {
 const {api} = useSession(), client = useQueryClient();
 const [token, setToken] = useState(''), [label, setLabel] = useState(''), [hours, setHours] = useState('24');
 const [busy, setBusy] = useState(false), [error, setError] = useState('');
 const [confirm, setConfirm] = useState<{description: string; run: () => Promise<unknown>}>();
 const revoked = agent.status === 'revoked';
 async function run(work: () => Promise<unknown>, message: string) {
  if (busy) return; setBusy(true); setError('');
  try {
   await work(); if (!api.active) return;
   await Promise.all([client.invalidateQueries({queryKey: ['agents']}), client.invalidateQueries({queryKey: ['grants', agent.id]}), client.invalidateQueries({queryKey: ['overview']})]);
   if (api.active) toast.success(message);
  } catch (error) {if (api.active) setError(visibleText(error instanceof Error ? error.message : 'Could not save change.'));}
  finally {if (api.active) setBusy(false);}
 }
 async function issue(event: FormEvent) {
  event.preventDefault();
  await run(async () => {
   const issued = await api.issueToken(agent.id, label, Math.round(Number(hours) * 3600000));
   if (api.active) {setToken(issued.token); setLabel('');}
  }, 'Task token issued. Save it now.');
 }
 const changeStatus = (status: Agent['status']) => api.setAgentStatus(agent.id, status);
 async function copyToken() {
  try {await navigator.clipboard.writeText(token); if (api.active) toast.success('Token copied. Keep it private.');}
  catch {if (api.active) setError('Clipboard unavailable. Copy the token from its text.');}
 }
 return <Dialog open onOpenChange={open => {if (!open && !busy) onClose();}}><DialogContent className="agent-dialog" busy={busy}>
  <DialogTitle>{visibleText(agent.name)}</DialogTitle><DialogDescription>Agent ID: {agent.id}. Manage its task tokens and exact grants.</DialogDescription>
  <div className="actions"><Badge variant={agent.status === 'enabled' ? 'default' : 'secondary'}>{agent.status}</Badge><Button asChild variant="outline"><Link to={'/audit?' + new URLSearchParams({agent_id: agent.id})}>View agent activity</Link></Button>
   {!revoked && <><Button variant="outline" disabled={busy || agent.status !== 'enabled'} onClick={() => setConfirm({description: 'Disable this agent and invalidate its unexecuted requests? You can enable it after reviewing access. Dispatched sends cannot be recalled.', run: () => changeStatus('disabled')})}>Disable agent</Button><Button variant="destructive" disabled={busy} onClick={() => setConfirm({description: `Permanently revoke ${visibleText(agent.name)} and all its tokens? Unexecuted requests will be invalidated. Dispatched sends cannot be recalled.`, run: () => changeStatus('revoked')})}>Revoke agent</Button></>}
  </div>
  {error && <p role="alert" className="warning">{error}</p>}
  {token && <section className="token-once" aria-label="New task token"><h3>Save this token now</h3><p>It is shown once. Keep it private. Hiding it or leaving this screen clears it.</p><pre id="issued-token">{token}</pre><div className="actions"><Button variant="outline" onClick={() => void copyToken()}><Copy size={16} />Copy token</Button><Button variant="ghost" onClick={() => setToken('')}>Hide token</Button></div>
   <pre>{`HTTP: ${location.origin}/api/v1/\nMCP: ${location.origin}/mcp (Streamable HTTP)\nAuthorization: Bearer AGENT_TOKEN\nCLI / SDK: use this deployment URL and AGENT_TOKEN.`}</pre><p className="hint">Replace AGENT_TOKEN with this agent’s token. Remove direct copies of protected provider keys from agent configs.</p>
  </section>}
  <h3 className="section-title"><KeyRound size={17} />Task tokens</h3>
  {agent.tokens.length === 0 ? <p>No tokens yet.</p> : <Table><TableHeader><TableRow><TableHead>Task</TableHead><TableHead>Expiry and status</TableHead><TableHead>Action</TableHead></TableRow></TableHeader><TableBody>{agent.tokens.map(item => <TableRow key={item.id}><TableCell>{visibleText(item.label)}<p>{visibleText(item.prefix)}…</p><small>Token ID: {item.id}</small></TableCell><TableCell><Badge>{item.revoked_at ? 'revoked' : item.expires_at <= Date.now() ? 'expired' : 'active'}</Badge><p>{new Date(item.expires_at).toLocaleString()}</p></TableCell><TableCell>{!item.revoked_at && !revoked && <Button variant="outline" disabled={busy} onClick={() => setConfirm({description: `Revoke task token ${visibleText(item.label)}? Its unexecuted requests will be invalidated. Dispatched sends cannot be recalled.`, run: () => api.revokeToken(agent.id, item.id)})}>Revoke {visibleText(item.label)}</Button>}</TableCell></TableRow>)}</TableBody></Table>}
  {!revoked && <form className="token-form" onSubmit={issue}><div><label htmlFor="task-label">Task token label</label><input id="task-label" required maxLength={100} value={label} onChange={event => setLabel(event.target.value)} /></div><div><label htmlFor="task-hours">Lifetime in hours (max 720)</label><input id="task-hours" type="number" required min="0.016667" max="720" step="any" value={hours} onChange={event => setHours(event.target.value)} /></div><Button disabled={busy || !!token}>Issue token</Button></form>}
  <GrantEditor agent={agent} busy={busy} onEnable={() => setConfirm({description: `Enable ${visibleText(agent.name)} with the reviewed grants and task tokens shown?`, run: () => changeStatus('enabled')})} />
  {confirm && <ConfirmDialog description={confirm.description} onCancel={() => setConfirm(undefined)} onConfirm={() => {void run(confirm.run, 'Access updated. Unexecuted requests use the current policy.'); setConfirm(undefined);}} />}
 </DialogContent></Dialog>;
}

function AgentProfile({agent}: {agent: Agent}) {
 const {api} = useSession(), client = useQueryClient();
 const {id, status} = agent, name = visibleText(agent.name);
 const [detail, setDetail] = useState(false);
 const [managing, setManaging] = useState(false), [resource, setResource] = useState<string>();
 const [saving, setSaving] = useState(false), [error, setError] = useState('');
 const access = useQuery({queryKey:['agent-access', id, agent.version], queryFn: ({signal}) => api.agentAccess(id, signal)});
 const files = useInfiniteQuery({queryKey: ['agent-files', id], initialPageParam: null as string | null,
  queryFn: ({signal, pageParam}) => api.agentFiles(id, pageParam, signal), getNextPageParam: page => page.cursor ?? undefined});
 const recent = useQuery({queryKey: ['activity', id], queryFn: ({signal}) =>
  api.audit(new URLSearchParams({agent_id:id, feed:'true', limit:'20'}).toString(), null, signal)});
 useActivityRefresh(id);
 const enabled = status === 'enabled', revoked = status === 'revoked';
 async function disable() {
  if (saving || !enabled) return;
  setSaving(true); setError('');
  try {
   await api.setAgentStatus(id, 'disabled');
   if (!api.active) return;
   await client.invalidateQueries({queryKey:['agents']});
   void client.invalidateQueries({queryKey:['overview']});
   if (!api.active) return;
   toast(name + ' is off. Its next request will be refused.', {duration:5000, action:{label:'Undo', onClick: async () => {
    if (!api.active) return;
    try {
     // Do not undo a later disable or enable a different set of grants.
     await api.setAgentStatus(id, 'enabled', agent.version + 1);
     if (api.active) toast.success(name + ' is on. Cancelled requests stay cancelled.');
    } catch (error) {if (api.active) toast.error(visibleText(error instanceof Error ? error.message : 'Could not undo.'));}
    if (api.active) void client.invalidateQueries({queryKey:['agents']});
   }}});
  } catch (error) {if (api.active) setError(visibleText(error instanceof Error ? error.message : 'Could not disable agent.'));}
  finally {if (api.active) setSaving(false);}
 }
 const failed = access.error || recent.error || files.error;
 return <article className="agent-profile">
  <header className="profile-title">
   <div><h2><bdi>{name}</bdi></h2>
    <p><span className="agent-state">{enabled ? <CheckCircle2 size={16} /> : <CircleOff size={16} />}{status}</span>
     <span title={stamp(agent.last_seen)}>Last seen {agent.last_seen ? ago(agent.last_seen) : 'never'}</span></p>
   </div>
   {enabled && <Button data-primary={!managing && !resource && !detail || undefined} variant="destructive" disabled={saving} onClick={() => void disable()}><Power size={16} />{saving ? 'Disabling…' : 'Disable agent'}</Button>}
  </header>
  {agent.description && <p className="agent-description"><bdi>{visibleText(agent.description)}</bdi></p>}
  {error && <p role="alert" className="warning">{error}</p>}
  {failed && <p role="alert" className="warning">{visibleText(failed.message)} <Button variant="outline" onClick={() => {
   if (access.error) void access.refetch(); if (files.error) void files.refetch(); if (recent.error) void recent.refetch();
  }}>Retry</Button></p>}
  <section aria-label="Explicit access">
   <div className="profile-heading"><h3>Access</h3><Button variant="ghost" onClick={() => setManaging(true)}><Settings2 size={16} />Manage agent</Button></div>
   {access.isPending && <Skeleton />}
   {!access.data?.rules.length && access.data && <p>No files or folders shared.</p>}
   {access.data?.rules.map(rule => {
    const blocked = rule.effect === 'deny', bits = (['read','write','delete'] as const).filter(bit => rule[bit]);
    const label = blocked ? 'Blocked' : bits.length === 3 ? 'Can edit' : 'Can ' + bits.join(', ');
    return <button key={rule.resource} disabled={revoked} className="profile-row" onClick={() => setResource(rule.resource)}>
     {rule.resource.endsWith('/') ? <Folder size={16} /> : <FileText size={16} />}
     <span><bdi>{visibleText(rule.resource)}</bdi>{rule.expiresAt !== null && <span>{rule.expiresAt <= Date.now() ? 'Expired' : 'Expires ' + stamp(rule.expiresAt)}</span>}</span>
     <span className={blocked ? 'is-blocked' : ''}>{blocked && <Ban size={16} />}{label}</span>{!revoked && <ChevronRight size={16} />}
    </button>;
   })}
  </section>
  <section aria-label="Files created or edited">
   <div className="profile-heading"><h3>Files created or edited</h3></div>
   {files.isPending && <Skeleton />}
   {files.data?.pages[0].files.length === 0 && <p>No live files from this agent.</p>}
   {files.data?.pages.flatMap(page => page.files).map(file => <Link className="profile-row" key={file.path} to={'/files?' + new URLSearchParams({open:file.path})}>
    <FileText size={16} /><bdi>{visibleText(file.path)}</bdi><span>{file.created ? file.edited ? 'Created and edited' : 'Created' : 'Edited'}</span><ChevronRight size={16} />
   </Link>)}
   {files.hasNextPage && <Button variant="ghost" disabled={files.isFetchingNextPage} onClick={() => void files.fetchNextPage()}>More files</Button>}
  </section>
  <section aria-label="Recent activity">
   <div className="profile-heading"><h3>Recent activity</h3><Link to={'/activity?' + new URLSearchParams({agent:id})}>See all <ChevronRight size={16} /></Link></div>
   {recent.isPending && <Skeleton />}
   {recent.data?.events.length === 0 && <p>No activity yet.</p>}
   {recent.data && <ActivityFeed recent events={recent.data.events} onDetail={setDetail} />}
  </section>
  {managing && <ManageAgent agent={agent} onClose={() => setManaging(false)} />}
  {resource && <Share resource={resource} close={() => setResource(undefined)} />}
 </article>;
}
