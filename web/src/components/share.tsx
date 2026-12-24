import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock3, Lock, ShieldCheck } from 'lucide-react';
import { type Bits, type ShareLevel, type ShareRow, type ShareUpdate } from '../lib/api';
import { useSession } from '../lib/session';
import { visibleText } from '../lib/review';
import { stamp } from '../lib/management';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Chip, useAgentOrder } from './pass';
import { Skeleton } from './ui/skeleton';

const levels = {
 edit: ['Can edit', 'Read, create, change and delete. Every change is kept.'],
 read: ['Can read', 'Open and search. No changes.'],
 none: ['No access', 'Nothing set here.'],
 blocked: ['Blocked', 'No access here, even if a parent folder allows it.'],
} as const;
const expires = {'1 hour': 1, '1 day': 24, '7 days': 168, Never: 0};
const edits = (bits: Bits) => bits.read && bits.write && bits.delete;
function describe(bits: Bits) {
 if (edits(bits)) return 'Can edit';
 if (bits.read && !bits.write && !bits.delete) return 'Can read';
 const names = Object.keys(bits).filter(key => bits[key as keyof Bits]);
 return names.length ? 'Custom (' + names.join(', ') + ' only)' : 'No access';
}

function AccessRow({row, resource, locked, busy, status, save}: {
 row: ShareRow; resource: string; locked: boolean; busy: boolean; status: string; save: (change: ShareUpdate) => void;
}) {
 const [editingExpiry, setEditingExpiry] = useState(false);
 const {level, expiresAt, agentId, inherited} = row;
 const name = visibleText(row.name), order = useAgentOrder()(agentId);
 const block = row.via.find(rule => rule.effect === 'deny' && !rule.lock);
 const parentBlock = block && block.resource !== resource;
 const parents = row.via.filter(rule => rule.effect === 'allow' && rule.resource !== resource);
 const from = parents.map(rule => visibleText(rule.resource)).join(', ');
 const inheritedEdit = edits(inherited);
 const origin = from && (level === 'none' || level === 'blocked' || expiresAt !== null && expiresAt <= Date.now()) ? ', from ' + from : '';
 const effective = row.status === 'disabled' ? 'Agent is off' : locked ? 'Locked' :
  block ? 'Blocked by ' + visibleText(block.resource) : describe(row.effective) + origin;
 const hint = parentBlock ? 'Blocked by a parent folder.' : level === 'blocked' ? levels.blocked[1] : inheritedEdit ? 'Inherits Can edit from ' + from + '. Choose Blocked to stop it here.' :
  level === 'custom' ? describe(row.bits) : levels[level][1];
 const canExpire = level === 'read' || level === 'edit';
 function disabled(choice: ShareLevel) {
  if (choice === 'none') return false;
  if (parentBlock) return true;
  if (choice === 'blocked') return false;
  return inheritedEdit || (choice === 'read' && inherited.read && !row.bits.write && !row.bits.delete);
 }
 function change(next: ShareLevel) {
  setEditingExpiry(false);
  // Keep a live expiry when switching levels. Resending one that already passed
  // would save a rule that grants nothing while the row reads Saved.
  const keep = expiresAt !== null && expiresAt > Date.now() ? expiresAt : null;
  save({changes: [next === 'read' || next === 'edit'
   ? {agentId, level: next, expiresAt: keep}
   : {agentId, level: next}]});
 }
 return <li className="share-row">
  <div className="agent-label"><Chip order={row.status === 'disabled' ? -1 : order} /><strong><bdi>{name}</bdi></strong>{row.status === 'disabled' && <Badge>Off</Badge>}</div>
  <div className="share-controls">
   {canExpire && <Button type="button" variant="ghost" aria-label={'Expires for ' + name} title="Expires…" aria-expanded={editingExpiry}
    disabled={busy} onClick={() => setEditingExpiry(!editingExpiry)}><Clock3 size={16} /></Button>}
   <select aria-label={'Access for ' + name} aria-describedby={'effective-' + agentId} value={level} disabled={busy} onChange={event => change(event.target.value as ShareLevel)}>
    {level === 'custom' && <option value="custom" disabled>{describe(row.bits)}</option>}
    {(Object.keys(levels) as ShareLevel[]).map(choice =>
     <option key={choice} value={choice} title={levels[choice][1]}
      disabled={disabled(choice)}>{levels[choice][0]}</option>)}
   </select>
  </div>
  <p id={'effective-' + agentId} className="share-effective"><bdi>{effective}</bdi>{expiresAt && <> · {expiresAt <= Date.now() ? 'Expired' : 'Expires ' + stamp(expiresAt)}</>}</p>
  <div className="share-description"><p><bdi>{hint}</bdi></p><span role="status">{status}</span></div>
  {editingExpiry && canExpire && <div className="expiry-actions">{Object.entries(expires).map(([label, hours]) =>
   <Button type="button" variant="outline" key={label} disabled={busy} onClick={() => {
    setEditingExpiry(false);
    save({changes: [{agentId, level, expiresAt: hours ? Date.now() + hours * 3600000 : null}]});
   }}>{label}</Button>)}</div>}
 </li>;
}

export function Share({resource, close}: {resource: string; close: () => void}) {
 const {api} = useSession(), client = useQueryClient();
 const query = useQuery({queryKey: ['access', resource], queryFn: ({signal}) => api.access(resource, signal), gcTime: 0});
 const state = query.data;
 const save = useMutation({
  mutationFn: (change: ShareUpdate) => api.share(state!.version, resource, change),
  onSuccess: async () => {
   if (!api.active) return;
   // The server recomputes inheritance. Never derive effective access from a select.
   await query.refetch();
   for (const key of ['files', 'grants', 'agent-access', 'overview', 'policy', 'safety']) void client.invalidateQueries({queryKey: [key]});
  },
 });
 const changedAgent = save.variables && 'changes' in save.variables ? save.variables.changes[0].agentId : undefined;
 const status = save.isPending ? 'Saving…' : save.isSuccess && !query.error ? 'Saved' : '';
 const busy = save.isPending || query.isFetching;
 const folder = resource.endsWith('/'), inherited = state?.askBefore.inheritedFrom;
 const title = resource.split('/').filter(Boolean).at(-1) ?? 'all files';
 const error = query.error || save.error;
 return <Dialog open onOpenChange={open => {if (!open && !save.isPending) close();}}>
  <DialogContent className="share-dialog" busy={save.isPending}>
   <DialogTitle>Share <bdi>{visibleText(title)}</bdi></DialogTitle>
   <DialogDescription><bdi>{visibleText(resource)}</bdi></DialogDescription>
   <div className="share-body">
    {query.isPending && <Skeleton />}
    {state?.locked && <p className="lock-hint"><Lock size={16} />Locked. No agent can open this file.</p>}
    {state && !state.agents.length && <p>No agents yet. Connect one in Agents to share this {state.kind}.</p>}
    <ul className={state?.locked ? 'locked' : ''}>{state?.agents.map(row =>
     <AccessRow key={row.agentId} row={row} resource={resource} locked={!!state.locked} busy={busy || !!error}
      status={changedAgent === row.agentId ? status : ''} save={save.mutate} />)}</ul>
   </div>
   {state && <div className="share-footer">
    <div className="settings-row">
     <h3>{folder ? <ShieldCheck size={16} /> : <Lock size={16} />}{folder ? 'Ask before delete or overwrite' : 'Lock file'}</h3>
     <button type="button" className="switch" role="switch" aria-label={folder ? 'Ask before delete or overwrite' : 'Lock file'}
      aria-checked={folder ? state.askBefore.on : state.locked} disabled={busy || !!error || !!inherited}
      onClick={() => save.mutate(folder ? {askBeforeDestructive: !state.askBefore.on} : {locked: !state.locked})} />
    </div>
    <p>{inherited ? <>On from <bdi>{visibleText(inherited)}</bdi></> : folder ? 'Agents wait for your approval.' : 'No agent can open, change or see a locked file.'}</p>
   </div>}
   <div className="share-done">
    {error ? <><p role="alert">{visibleText(error.message)}</p><Button variant="outline" disabled={busy} onClick={() => {save.reset(); void query.refetch();}}>Reload</Button></> : <span role="status">{!changedAgent && status}</span>}
    <Button data-primary disabled={save.isPending} onClick={close}>Done</Button>
   </div>
  </DialogContent>
 </Dialog>;
}
