import { useEffect, useRef, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, BellOff, Clock3, Eye, FilePenLine, FilePlus2, FolderOpen, History, Search, Send, Trash2, Undo2, Zap } from 'lucide-react';
import { toast } from 'sonner';
import type { AuditEvent } from '../lib/api';
import { useSession } from '../lib/session';
import { ago, stamp, useOwnerTask } from '../lib/management';
import { visibleText } from '../lib/review';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { ConfirmDialog } from './ui/confirm-dialog';
import { Chip, useAgentOrder } from './pass';
import './activity.css';

function day(timestamp: number) {
 const date = new Date(timestamp), today = new Date();
 if (date.toDateString() === today.toDateString()) return 'Today';
 today.setDate(today.getDate() - 1);
 return date.toDateString() === today.toDateString() ? 'Yesterday' :
  date.toLocaleDateString(undefined, {month:'short', day:'numeric', year:'numeric'});
}

function metadata(event: AuditEvent) {
 return JSON.parse(event.metadata) as {revision?: string; previous_revision?: string | null; denied_by?: string; method?: string; hostname?: string; upstream_status?: number};
}
function previous(event: AuditEvent) {
 const fields = metadata(event);
 // New writes record the prior revision in their own event. Older lockers
 // resolve it from the action, with an empty string for a known create.
 return 'previous_revision' in fields ? fields.previous_revision ?? '' : event.previous_revision;
}
const folder = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
function groupEvents(events: AuditEvent[], collapse: boolean) {
 const reads = new Map<string, AuditEvent[]>(), groups: AuditEvent[][] = [];
 for (const event of events) {
  if (collapse && event.operation === 'file.read' && event.result === 'read') {
   const key = [event.agent_id, day(event.timestamp), folder(event.target)].join(':');
   const existing = reads.get(key);
   if (existing && existing[0].timestamp - event.timestamp < 600000) {existing.push(event); continue;}
   const group = [event]; reads.set(key, group); groups.push(group);
  } else groups.push([event]);
 }
 return groups;
}

function describe(events: AuditEvent[]) {
 const [event] = events, {result, operation, decision} = event, fields = metadata(event);
 // A send is recorded against its key's ID. Show the request, never a bare ID.
 const sending = operation.startsWith('proxy.') || !!event.approval_id && !event.target.startsWith('/');
 const target = !sending ? event.target : fields.hostname ? `${fields.method} ${fields.hostname}` : 'a request with a saved key', about = target.startsWith('a request') ? '' : ' a request for';
 if (operation === 'approval.decision') return [decision === 'deny' ? Ban : Clock3, (decision === 'deny' ? 'denied' : 'approved') + about, target] as const;
 if (operation === 'approval.invalidated' || operation === 'approval.expired') return [Clock3, 'closed' + about, target, result] as const;
 if (operation.startsWith('notification.') && decision === 'deny') return [BellOff, 'could not send a notification for', target, event.reason_code.replaceAll('_', ' ')] as const;
 if (decision === 'deny') {
  const reason = event.reason_code === 'agent_disabled' ? 'Agent off' :
   ({locked:'Locked', blocked:'Blocked', no_grant:'Not shared'} as Record<string, string>)[fields.denied_by ?? ''] ??
   (event.reason_code === 'access_denied' ? 'Not shared' : event.reason_code.replaceAll('_', ' '));
  return [Ban, 'was refused', target, reason] as const;
 }
 if (decision === 'pending') return [Clock3, 'requested approval for', target] as const;
 if (result === 'written') {
  const source = previous(event);
  const verb = source === '' ? 'created' : source ? 'edited' : 'wrote';
  return [source === '' ? FilePlus2 : FilePenLine, verb, target] as const;
 }
 if (result === 'deleted') return [Trash2, 'deleted', target] as const;
 if (result === 'restored') return [History, 'restored', target] as const;
 if (operation === 'files.list') return [FolderOpen, 'listed', target] as const;
 if (operation === 'files.search') return [Search, 'searched', target] as const;
 if (operation === 'file.read' || operation === 'file.metadata') {
  const count = new Set(events.map(e => e.target)).size;
  if (count > 1) return [Eye, 'read ' + count + ' files in', folder(target)] as const;
  return [Eye, operation === 'file.metadata' ? 'checked details for' : 'read', target] as const;
 }
 if (operation === 'proxy.dispatch') return [Send, 'sent', target] as const;
 if (operation === 'proxy.result') return [Send, 'got ' + (fields.upstream_status ?? 'an answer') + ' back from', 'its request'] as const;
 if (operation === 'identity.read') return [Eye, 'checked its access', ''] as const;
 if (operation === 'secrets.list') return [Eye, 'listed its keys', ''] as const;
 if (operation === 'action.result.read') return [Eye, 'read a result for', target] as const;
 return [Zap, operation.replaceAll('.', ' ') + ' · ' + result.replaceAll('_', ' '), target] as const;
}

function EventSummary({events}: {events: AuditEvent[]}) {
 const [event] = events, [Icon, verb, target, reason] = describe(events), order = useAgentOrder()(event.agent_id);
 const directory = target.endsWith('/') || reason || !target.startsWith('/') ? '' : folder(target);
 return <>
  <Chip order={order} className={event.actor_kind === 'owner' ? 'chip-owner' : undefined}><Icon /></Chip>
  <span className="activity-description"><strong><bdi>{visibleText(event.actor_name)}</bdi></strong> {visibleText(verb)}{' '}
   <bdi>{visibleText(target.slice(directory.length))}</bdi>
   {directory && <span className="activity-location"> in <bdi>{visibleText(directory)}</bdi></span>}
   {reason && <span className="activity-reason">{visibleText(reason)}</span>}
  </span>
 </>;
}

// The existing overview poll carries all new event IDs. Ignore dashboard reads
// so rendering Activity cannot cause its own data to refresh forever.
export function useActivityRefresh(agent?: string) {
 const client = useQueryClient();
 const {overview} = useOutletContext<{overview?: {events: AuditEvent[]}}>();
 const latest = useRef(overview);
 useEffect(() => {
  if (!overview || latest.current === overview) return;
  latest.current = overview;
  if (overview.events.some(e => e.actor_kind === 'agent' && (!agent || agent === e.agent_id) ||
      ['written','deleted','restored'].includes(e.result) || e.operation === 'approval.decision')) {
   void client.invalidateQueries({queryKey: ['activity']});
   if (agent) void client.invalidateQueries({queryKey: ['agent-files', agent]});
  }
  if (agent && overview.events.some(e => e.agent_id === agent || e.operation === 'agent.status')) void client.invalidateQueries({queryKey: ['agents']});
 }, [client, overview, agent]);
}

export function ActivityFeed({events, recent = false, onDetail}: {events: AuditEvent[]; recent?: boolean; onDetail?: (open: boolean) => void}) {
 const [active, setActive] = useState<AuditEvent[]>();
 const groups = groupEvents(events, !recent);
 return <div className="activity-feed" onKeyDown={event => {
  if (active || !['ArrowDown','ArrowUp'].includes(event.key)) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.activity-row'));
  const index = rows.indexOf(event.target as HTMLButtonElement);
  if (index >= 0) {event.preventDefault(); rows[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();}
 }}>
  {groups.map((group, index) => {
   const [event] = group, date = day(event.timestamp);
   return <div key={event.id}>
    {!recent && (!index || day(groups[index-1][0].timestamp) !== date) && <h2>{date}</h2>}
    <button className={'activity-row' + (event.decision === 'deny' ? ' is-denied' : '')} onClick={() => {setActive(group); onDetail?.(true);}}>
     <EventSummary events={group} />
     <time title={stamp(event.timestamp)} dateTime={new Date(event.timestamp).toISOString()}>{ago(event.timestamp)}</time>
    </button>
   </div>;
  })}
  {active && <EventDetail events={active} close={() => {setActive(undefined); onDetail?.(false);}} />}
 </div>;
}

function EventDetail({events, close}: {events: AuditEvent[]; close: () => void}) {
 const [event] = events, {revision} = metadata(event);
 return <Dialog open onOpenChange={open => {if (!open) close();}}>
  <DialogContent className="activity-detail" onKeyDown={e => {
   if (e.key.toLowerCase() === 'u' && !e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector('[role=alertdialog]'))
    e.currentTarget.querySelector<HTMLButtonElement>('[data-undo]')?.click();
  }}>
   <DialogTitle><EventSummary events={events} /></DialogTitle>
   <DialogDescription>{stamp(event.timestamp)}</DialogDescription>
   {revision && ['written','deleted'].includes(event.result) && <UndoChange event={event} revision={revision} close={close} />}
   {events.length > 1 && <ul>{events.map(e => <li key={e.id}><bdi>{visibleText(e.target)}</bdi> · {stamp(e.timestamp)}</li>)}</ul>}
   <div className="actions">
    {event.agent_id && <Link className="text-link" to={'/agents/' + encodeURIComponent(event.agent_id)}>View agent</Link>}
    {event.action_id && <Link className="text-link" to={'/audit?' + new URLSearchParams({action_id:event.action_id, include_routine:'true'})}>Full timeline</Link>}
    {event.decision === 'pending' && <Link className="text-link" to="/approvals">Review requests</Link>}
   </div>
   <details><summary>Event details</summary>{events.map(({previous_revision: _, ...raw}) => <pre key={raw.id}>{visibleText(JSON.stringify(raw, null, 2))}</pre>)}</details>
  </DialogContent>
 </Dialog>;
}

function UndoChange({event, revision, close}: {event: AuditEvent; revision: string; close: () => void}) {
 const {api} = useSession(), client = useQueryClient(), task = useOwnerTask();
 const [confirm, setConfirm] = useState(false);
 const path = event.target, deleting = event.result === 'deleted', source = deleting ? revision : previous(event);
 const history = useQuery({queryKey: ['undo', event.id], gcTime: 0, queryFn: async ({signal}) => {
  const {revisions} = await api.revisions(path, null, signal);
  const current = revisions.find(item => item.current), before = revisions.find(item => item.revision === source);
  if ((!deleting && current?.revision !== revision) || (deleting && current)) return {reason:'A newer change has replaced this one.'};
  if (source == null || (source && !before)) return {reason:'The previous version is no longer available.'};
  if (!deleting && before && current && before.length! + current.length! <= 256 * 1024) {
   const [old, next] = await Promise.all([before, current].map(async item =>
    new Uint8Array(await (await api.fileDownload(path, item.revision, signal)).arrayBuffer())));
   const {reviewDiff} = await import('../lib/review-diff');
   return {diff: reviewDiff(old, next)};
  }
  return {};
 }});
 const diff = history.data?.diff, reason = history.data?.reason;
 const disabled = history.isPending || !!history.error || !!reason || task.busy;
 async function undo() {
  setConfirm(false);
  const done = await task.run(async () => {
   if (source) await api.restore(source, revision);
   else await api.deleteFile({path, revision});
   for (const key of ['activity','agent-files','files']) void client.invalidateQueries({queryKey: [key]});
  });
  if (done) {close(); toast.success('Change undone.');}
 }
 return <section>
  {diff && <div className="review-changes">{diff.unchanged ? <p>File contents are identical.</p> : <>
   <p>Changes from line {diff.line}</p>{diff.removed && <pre className="removed">{diff.removed}</pre>}{diff.added && <pre className="added">{diff.added}</pre>}
  </>}</div>}
  {reason && <p>{reason}</p>}
  {(history.error || task.error) && <p role="alert" className="warning">{task.error || visibleText(history.error!.message)}</p>}
  <Button data-primary data-undo disabled={disabled} onClick={() => setConfirm(true)}><Undo2 size={16} />Undo</Button>
  {confirm && <ConfirmDialog description={(source ? 'Restore the previous version of ' : 'Delete the newly created file ') + visibleText(path) + '? This only applies if the revision has not changed.'} onConfirm={() => void undo()} onCancel={() => setConfirm(false)} />}
 </section>;
}
