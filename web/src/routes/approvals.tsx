import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import { Check, Fingerprint, X } from 'lucide-react';
import { toast } from 'sonner';
import type { ActionState, DecisionResult, Overview } from '../lib/api';
import { useSession } from '../lib/session';
import { loadReview, visibleText } from '../lib/review';
import { ago } from '../lib/management';
import { Button } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { ApprovalReview } from '../components/approval-review';
import { Badge } from '../components/ui/badge';
import { Chip, Countdown, Dial, Seal } from '../components/pass';

const wants: Record<string, string> = {
 'proxy.request': 'send a request with a saved key', 'file.write': 'write a file', 'file.delete': 'delete a file', 'file.read': 'read a file',
 'files.list': 'look inside a folder', 'secrets.list': 'list its keys',
};
export default function Approvals() {
 const {api, keysEnabled} = useSession(), client = useQueryClient();
 const {overview, visible} = useOutletContext<{overview?: Overview; visible: boolean}>();
 const [state, setState] = useState('pending'), [offset, setOffset] = useState(0), [selected, setSelected] = useState<string[]>([]);
 const [reason, setReason] = useState(''), [result, setResult] = useState<DecisionResult>(), [states, setStates] = useState<Record<string, ActionState>>({});
 const [confirm, setConfirm] = useState<{description: string; run: () => void}>();
 const [now, setNow] = useState(Date.now());
 const list = useQuery({queryKey: ['approvals', keysEnabled, state, offset, overview?.pending_version], queryFn: ({signal}) => api.approvals(state, offset, signal), placeholderData: keepPreviousData, enabled: visible});
 const reviews = useQueries({queries: selected.map(id => ({queryKey: ['review', id], queryFn: ({signal}: {signal: AbortSignal}) => loadReview(api, id, signal), staleTime: Infinity, gcTime: 0, refetchOnReconnect: false}))});
 const statuses = useQuery({queryKey: ['review-states', selected, overview?.pending_version], queryFn: async ({signal}) => {
  const entries = await Promise.all(selected.map(async id => {
   const review = client.getQueryData<Awaited<ReturnType<typeof loadReview>>>(['review', id]);
   return review ? [id, (await api.action(review.data.id, signal)).status] as const : null;
  })); return Object.fromEntries(entries.filter(entry => entry !== null));
 }, enabled: visible && selected.length > 0 && reviews.every(review => !!review.data), gcTime: 0});
 useEffect(() => {if (statuses.data) setStates(previous => ({...previous, ...statuses.data}));}, [statuses.data]);
 // Expiry is a local deadline, independent of polling or network availability.
 useEffect(() => {
  const next = Math.min(...reviews.map(r => r.data?.data.expires_at ?? Infinity).filter(time => time > now));
  if (!Number.isFinite(next)) return;
  const timer = setTimeout(() => setNow(Date.now()), Math.min(2147483647, Math.max(1, next - Date.now() + 1)));
  return () => clearTimeout(timer);
 }, [reviews, now]);
 const mutation = useMutation({mutationFn: async ({decision, ids}: {decision: 'approve' | 'deny'; ids: string[]}) => {
  const members = ids.map(id => {
   const review = reviews[selected.indexOf(id)]?.data;
   if (!review || (decision === 'approve' && (!review.verified || (states[id] ?? review.data.status) !== 'pending' || review.data.expires_at <= Date.now()))) throw new Error('Every selected request must be loaded, verified, and pending.');
   return {id, digest: review.data.digest};
  }); return api.decide(members, decision, reason);
 }, onSuccess: data => {
  if (!api.active) return;
  setResult(data); setStates(previous => ({...previous, ...Object.fromEntries(data.results.filter(item => item.status).map(item => [item.approval_id, item.status!]))}));
  toast.success('Decision recorded. Check each request’s execution state.');
  void client.invalidateQueries({queryKey: ['overview']}); void client.invalidateQueries({queryKey: ['approvals']}); void client.invalidateQueries({queryKey: ['review-states']});
 }, onError: error => {if (api.active) toast.error(visibleText(error.message));}});
 const revoke = useMutation({mutationFn: (id: string) => api.revokeAgent(id), onSuccess: () => {if (!api.active) return; toast.success('Agent revoked.'); void client.invalidateQueries({queryKey: ['overview']});}, onError: error => {if (api.active) toast.error(visibleText(error.message));}});
 const busy = mutation.isPending || revoke.isPending;
 const decide = (decision: 'approve' | 'deny', ids = selected) => setConfirm({description: `${decision === 'approve' ? 'Approve' : 'Deny'} exactly ${ids.length} selected request${ids.length === 1 ? '' : 's'}? This decision applies only to the digests shown.`, run: () => mutation.mutate({decision, ids})});
 const valid = reviews.length > 0 && reviews.every((review, i) => review.data?.verified && (states[selected[i]] ?? review.data.data.status) === 'pending' && review.data.data.expires_at > Math.max(now, Date.now()));
 const canDeny = reviews.length > 0 && reviews.every(review => review.data) && reviews.some((review, i) => review.data && (states[selected[i]] ?? review.data.data.status) === 'pending' && review.data.data.expires_at > Math.max(now, Date.now()));
 // The list carries the agent's name, which is unique, but not its ID.
 const agents = useQuery({queryKey: ['agents'], queryFn: ({signal}) => api.agents(signal), staleTime: Infinity});
 const orderOf = (name: string) => agents.data?.agents.findIndex(agent => agent.name === name) ?? -1;
 function select(id: string, checked: boolean) {
  if (!checked) {setSelected(previous => previous.filter(member => member !== id)); return;}
  if (selected.length >= 20) {toast.error('Select at most 20 requests per batch.'); return;}
  setSelected(previous => [...previous, id]);
 }
 return <>
  <p className="page-description"><strong id="pending-count">{overview?.pending_count ?? '–'}<span className="sr-only"> pending approvals</span></strong> waiting for you.{overview?.oldest_pending_at ? ' The oldest has waited ' + Math.max(0, Math.floor((Date.now() - overview.oldest_pending_at) / 60000)) + ' min.' : ''} Read each request in full, then approve or deny.</p>
  <div className="queue-heading"><div><h2>Review requests</h2><p>Nothing starts selected. Folder rules determine what needs review.{keysEnabled && ' Every proxy send needs a decision.'}</p></div><div><label htmlFor="approval-state">Show approvals</label><select id="approval-state" value={state} onChange={event => {setState(event.target.value); setOffset(0);}}>{['pending', 'all', 'approved', 'denied', 'expired', 'invalidated'].map(value => <option key={value} value={value}>{value === 'all' ? 'All states' : value[0].toUpperCase() + value.slice(1)}</option>)}</select></div></div>
  {list.isLoading && <Skeleton />}{list.error && <p role="alert" className="warning">{visibleText(list.error.message)} {list.data && 'Showing the last successful list.'}</p>}
  <div id="approval-list" aria-busy={list.isFetching}>{!list.isLoading && !list.error && list.data?.approvals.length === 0 && <div className="empty"><Dial state="locked" orders={[]} small /><h3>All clear for now</h3><p>No requests in this view. New requests will appear here automatically.</p><p className="hint">Approvals wait in this app and expire if unanswered.</p></div>}
   {list.data?.approvals.map(item => {
    const late = item.expires_at <= Date.now(), status = item.status === 'pending' && late ? 'expired' : item.status;
    return <label className="queue-row" key={item.approval_id}><input type="checkbox" checked={selected.includes(item.approval_id)} disabled={busy} onChange={event => select(item.approval_id, event.target.checked)} />
     <Chip order={orderOf(item.agent_name)}><Fingerprint /></Chip>
     <span className="queue-text"><strong><bdi>{visibleText(item.agent_name)}</bdi> wants to {wants[item.operation] ?? item.operation.replaceAll('.', ' ')}</strong>
      {item.target.startsWith('/') && <span><bdi>{visibleText(item.target)}</bdi></span>}
      <small>{visibleText(item.token_label)} · {visibleText(item.operation)} · asked {ago(item.created_at)}{status !== 'pending' && ' · ' + new Date(item.created_at).toLocaleString()}</small></span>
     {status === 'pending' ? <Countdown from={item.created_at} until={item.expires_at} /> : <span className="queue-state"><Badge>{status}</Badge>{item.approval_state === 'approved' && <small>Decision: approved</small>}</span>}
    </label>;
   })}
  </div><div className="actions pagination">{offset > 0 && <Button variant="outline" onClick={() => setOffset(Math.max(0, offset - 50))}>Previous requests</Button>}{list.data?.approvals.length === 50 && <Button variant="outline" onClick={() => setOffset(offset + 50)}>More requests</Button>}</div>
  <div id="review-list">{selected.map((id, i) => <ApprovalReview key={id} review={reviews[i].data} error={reviews[i].error} status={states[id] ?? reviews[i].data?.data.status} busy={busy} changedHost={reviews.some(other => other.data?.data.input.secret && other.data.data.input.secret === reviews[i].data?.data.input.secret && other.data.data.input.request && reviews[i].data?.data.input.request && new URL(other.data.data.input.request.url).hostname !== new URL(reviews[i].data.data.input.request.url).hostname)} onDecide={decision => decide(decision, [id])} onRevoke={() => {
   const agentId = reviews[i].data?.data.digest_context.agent_id;
   if (agentId) setConfirm({description: 'Revoke this agent and invalidate its unexecuted requests? Dispatched sends cannot be recalled.', run: () => revoke.mutate(agentId)});
  }} />)}</div>
  {selected.length > 0 && <section id="batch" className="panel batch"><h3>Decide selected requests</h3><p>{selected.length} explicitly selected request{selected.length === 1 ? '' : 's'}. Each complete request and digest is shown above. Loading does not mean you have read it.</p><label htmlFor="decision-reason">Reason (optional)</label><input id="decision-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} /><div className="actions"><Button disabled={!valid || busy} onClick={() => decide('approve')}><Check size={16} />Approve {selected.length} selected</Button><Button variant="outline" disabled={!canDeny || busy} onClick={() => decide('deny')}><X size={16} />Deny {selected.length} selected</Button><Button variant="ghost" disabled={busy} onClick={() => {setSelected([]); setReason(''); setResult(undefined);}}>Clear selection</Button></div>{result && <DecisionStamp result={result} />}<details open={!!result}><summary>Receipt</summary><pre id="decision-result" role="status">{result ? visibleText(JSON.stringify(result, null, 2)) : ''}</pre></details></section>}
  {confirm && <ConfirmDialog description={confirm.description} onCancel={() => setConfirm(undefined)} onConfirm={() => {confirm.run(); setConfirm(undefined);}} />}
 </>;
}

function DecisionStamp({result: {results}}: {result: DecisionResult}) {
 const done = results.filter(item => !item.error_code), denied = done.every(item => item.status === 'denied'), failed = results.length - done.length;
 if (failed === results.length) return null;
 return <div className="stamp"><Seal kind={denied ? 'denied' : 'approved'} /><p><strong>{denied ? 'Denied' : 'Approved'}</strong>{failed ? ` ${failed} of ${results.length} could not be decided. See the receipt.` : denied ? ' Nothing ran.' : ' Watch each request finish above.'}</p></div>;
}
