import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Fingerprint, KeyRound, X } from 'lucide-react';
import { toast } from 'sonner';
import { describe } from '../../../src/describe';
import type { ActionState, Approval } from '../lib/api';
import { useSession } from '../lib/session';
import { loadReview, visibleText, type LoadedReview } from '../lib/review';
import { reveal } from '../lib/review-diff';
import { Button } from './ui/button';
import { ConfirmDialog } from './ui/confirm-dialog';
import { Skeleton } from './ui/skeleton';
import { Chip, Countdown, HoldButton, Seal, useAgentOrder } from './pass';

const limit = 4000;
/** What will happen, in the same words and with the same limits as the phone page. Every hidden character shows as a code. */
export function RequestSummary({review: {data: {input}, content, diff}}: {review: LoadedReview}) {
 const text = useMemo(() => {
  try {return content && new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(content);} catch {return null;}
 }, [content]);
 const headers = Object.entries(input.request?.headers ?? {});
 // File changes store a path. Gated reads, lists and searches store a target.
 const removing = !input.request && !input.revision, target = input.path ?? input.target, listing = input.operation === 'files.list';
 const {q, filters = {}} = input.parameters ?? {}, used = Object.entries(filters).filter(([, value]) => value !== undefined);
 return <dl className="request-facts">
  {input.request ? <>
   <div><dt>Request</dt><dd><code>{reveal(input.request.method + ' ' + input.request.url)}</code></dd></div>
   <div><dt>Key</dt><dd><KeyRound size={15} />{reveal(input.secret ?? '')}</dd></div>
   {!!headers.length && <div><dt>Headers</dt><dd><code>{reveal(headers.map(([name, value]) => name + ': ' + value).join('\n'))}</code></dd></div>}
  </> : input.operation === 'secrets.list' ? <div><dt>Shares</dt><dd>Key names and allowed hosts. Never key values.</dd></div>
   : <div><dt>{listing ? 'Folder' : 'File'}</dt><dd><code>{reveal(target ?? 'Unknown. Open the full review.')}</code></dd></div>}
  {listing && q !== undefined && <div><dt>Search</dt><dd><code>{reveal(q)}</code></dd></div>}
  {listing && used.length > 0 && <div><dt>Filters</dt><dd><code>{reveal(used.map(([name, value]) => name + ': ' + value).join('\n'))}</code></dd></div>}
  {diff && !diff.unchanged ? <div><dt>Changes from line {diff.line}</dt><dd className="review-changes">{diff.removed && <pre className="removed">{diff.removed}</pre>}{diff.added && <pre className="added">{diff.added}</pre>}</dd></div>
   : content && <div><dt>{input.request ? 'Body' : removing ? 'Content now' : 'Content'} · {content.length.toLocaleString()} bytes</dt><dd>
    {text === null ? 'Binary content. Open the full review to inspect it.' : text ? <pre tabIndex={0}>{reveal(text.slice(0, limit))}</pre> : 'Empty'}
    {text && text.length > limit && <small>Showing {limit.toLocaleString()} of {text.length.toLocaleString()} characters. Open the full review to read the rest.</small>}
   </dd></div>}
 </dl>;
}

const unfinished = ['pending', 'ready', 'executing'];
const outcomes: Partial<Record<ActionState, string>> = {
 succeeded: 'Done. The agent has its answer.', failed: 'It ran, but it failed. See Activity for details.',
 unknown: 'The result is unknown. Check the destination before asking again.', invalidated: 'Something changed first, so nothing ran.',
};
/** The oldest waiting request. Nothing here can approve until every byte is verified. */
export function RequestCard({item, more, onPin, onDecided, onDone}: {item: Approval; more: number; onPin: () => void; onDecided: () => void; onDone: () => void}) {
 const {api} = useSession(), client = useQueryClient(), orderOf = useAgentOrder();
 const [asking, setAsking] = useState(false);
 const review = useQuery({queryKey: ['review', item.approval_id], queryFn: ({signal}) => loadReview(api, item.approval_id, signal), staleTime: Infinity, gcTime: 0, refetchOnReconnect: false});
 const decide = useMutation({mutationFn: async (decision: 'approve' | 'deny') => {
  if (!review.data || decision === 'approve' && !review.data.verified) throw new Error('This request is not verified yet.');
  const {results: [result]} = await api.decide([{id: item.approval_id, digest: review.data.data.digest}], decision, '');
  if (result.error_code) throw new Error('Nothing was decided: ' + result.error_code.replaceAll('_', ' ') + '.');
  return decision;
 }, onMutate: onPin, onSuccess: onDecided, onError: error => {onDone(); if (api.active) toast.error(visibleText(error.message));}, onSettled: () => {
  if (api.active) for (const key of ['overview', 'approvals', 'activity']) void client.invalidateQueries({queryKey: [key]});
 }});
 const status = useQuery({queryKey: ['outcome', item.id], queryFn: ({signal}) => api.action(item.id, signal), enabled: decide.data === 'approve', gcTime: 0,
  refetchInterval: query => unfinished.includes(query.state.data?.status ?? 'ready') && query.state.dataUpdateCount < 40 ? 1500 : false});
 const order = orderOf(review.data?.data.digest_context.agent_id), name = visibleText(item.agent_name);
 if (decide.data) {
  const approved = decide.data === 'approve', result = status.data?.status;
  return <section className="request-card is-decided" aria-label="Decision">
   <Seal kind={approved ? 'approved' : 'denied'} />
   <div role="status"><h2>{approved ? 'Approved' : 'Denied'}</h2>
    <p>{!approved ? `${name} was turned down. Nothing ran.` : outcomes[result!] ?? `${name} is carrying on now.`}</p></div>
   <Button variant="outline" autoFocus onClick={onDone}>{more ? 'Next request' : 'Done'}</Button>
  </section>;
 }
 const words = review.data && describe(review.data.data, review.data.data.input);
 const late = item.expires_at <= Date.now(), blocked = !review.data?.verified || late || decide.isPending;
 return <section className="request-card" aria-label="Waiting for you">
  <header><Chip order={order} className="chip-large"><Fingerprint /></Chip>
   <div><h2><bdi>{name}</bdi> wants to {words?.ask ?? 'do something'}</h2><p>Task: <bdi>{visibleText(item.token_label)}</bdi></p></div>
   <Countdown from={item.created_at} until={item.expires_at} />
  </header>
  {review.isPending && <Skeleton />}
  {(review.error || review.data?.error) && <p role="alert" className="warning">{visibleText(review.error?.message ?? review.data!.error!)}</p>}
  {review.data && <RequestSummary review={review.data} />}
  <footer>
   <Button variant="outline" disabled={!review.data || late || decide.isPending} onClick={() => decide.mutate('deny')}><X size={18} />Deny</Button>
   <HoldButton disabled={blocked} onHold={() => decide.mutate('approve')} onPress={() => setAsking(true)}>{decide.isPending ? 'Sealing…' : 'Hold to approve'}</HoldButton>
  </footer>
  <Link className="text-link" to="/approvals">{more ? `Full review, and ${more} more waiting` : 'Open the full review'}</Link>
  {asking && <ConfirmDialog description={`Approve this request from ${name}? This decision applies only to what is shown.`} onCancel={() => setAsking(false)} onConfirm={() => {setAsking(false); decide.mutate('approve');}} />}
 </section>;
}
