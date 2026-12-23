import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Send } from 'lucide-react';
import type { Channel, ChannelKind } from '../lib/api';
import { useSession } from '../lib/session';
import { visibleText } from '../lib/review';
import { stamp, useOwnerTask } from '../lib/management';
import { Button } from './ui/button';
import { ConfirmDialog } from './ui/confirm-dialog';
import { Skeleton } from './ui/skeleton';

const kinds: {kind: ChannelKind; name: string; hint: string; rejected: string}[] = [
 {kind: 'telegram', name: 'Telegram', hint: 'Create a bot with @BotFather, send it a message, then enter your numeric chat ID. Use a private chat. Everyone in it can approve requests.', rejected: 'Check the bot token and chat ID.'},
 {kind: 'ntfy', name: 'ntfy', hint: 'Subscribe to this topic in the ntfy app before you save. It works like a password: anyone who knows it can approve requests.', rejected: 'Check the topic.'},
 {kind: 'webhook', name: 'Webhook', hint: 'Receives JSON with a short description and a review link. Anyone who can read it can approve requests.', rejected: 'Check the address.'},
];
function status(channel: Channel | undefined, name: string, rejected: string) {
 if (!channel) return 'Not set up';
 if (!channel.last_result) return 'Saved. Nothing sent yet.';
 if (channel.last_result === 'sent') return 'Last message sent ' + stamp(channel.last_attempt_at);
 const reason = channel.last_result === 'timeout' ? `${name} took too long to answer.` : channel.last_result === 'unreachable' ? `Could not reach ${name}.`
  : `${name} refused it${channel.last_result.startsWith('http_') ? ' (' + channel.last_result.slice(5) + ')' : ''}. ${rejected}`;
 return `Last message failed ${stamp(channel.last_attempt_at)}. ${reason}`;
}

export function NotificationSettings() {
 const {api} = useSession(), client = useQueryClient(), task = useOwnerTask();
 const [editing, setEditing] = useState<ChannelKind>(), [removing, setRemoving] = useState<Channel>();
 const query = useQuery({queryKey: ['notifications'], queryFn: ({signal}) => api.notifications(signal), gcTime: 0});
 const channel = (kind: ChannelKind) => query.data?.channels.find(item => item.kind === kind);
 const run = (work: () => Promise<string>) => task.run(async () => {
  try {return await work();} finally {if (api.active) await client.invalidateQueries({queryKey: ['notifications']});}
 });
 function save(event: FormEvent<HTMLFormElement>, kind: ChannelKind, name: string) {
  event.preventDefault();
  const config = Object.fromEntries([...new FormData(event.currentTarget)].map(([field, value]) => [field, String(value).trim()]));
  void run(async () => {
   const saved = channel(kind);
   await api.saveChannel(kind, {expected_version: saved?.version ?? 0, enabled: saved?.enabled ?? true, config});
   setEditing(undefined); return `${name} saved. Send a test to check it.`;
  });
 }
 return <section id="notifications" className="panel" aria-labelledby="notifications-title">
  <div className="settings-row"><h2 id="notifications-title"><Bell size={16} />Remote notifications</h2></div>
  <p>Get a message when an agent needs your approval. The link opens the request on your phone. Opening it approves nothing.</p>
  {query.error ? <p role="alert">{visibleText(query.error.message)} <Button variant="outline" onClick={() => void query.refetch()}>Try again</Button></p> : !query.data ? <Skeleton /> : <ul className="channels">
   {kinds.map(({kind, name, hint, rejected}) => {
    const saved = channel(kind), open = editing === kind;
    return <li key={kind} data-channel={kind}>
     <div className="settings-row"><h3>{name}</h3>{saved
      ? <button type="button" className="switch" role="switch" aria-label={`${name} notifications`} aria-checked={saved.enabled} disabled={task.busy}
        onClick={() => void run(async () => {await api.saveChannel(kind, {expected_version: saved.version, enabled: !saved.enabled}); return saved.enabled ? `${name} is off. Links already sent no longer work.` : `${name} is on.`;})}><span>{saved.enabled ? 'On' : 'Off'}</span></button>
      : !open && <Button variant="outline" disabled={task.busy} aria-label={`Set up ${name}`} onClick={() => setEditing(kind)}>Set up</Button>}</div>
     <p className={saved?.last_result && saved.last_result !== 'sent' ? 'channel-failed' : undefined}>{status(saved, name, rejected)}</p>
     {open ? <ChannelForm kind={kind} name={name} hint={hint} replacing={!!saved} busy={task.busy} onSubmit={event => save(event, kind, name)} onCancel={() => setEditing(undefined)} />
      : saved && <div className="actions">
       <Button variant="outline" disabled={task.busy} aria-label={`Send ${name} test`} onClick={() => void run(async () => {const {sent} = await api.testChannel(kind); if (!sent) throw new Error(`The ${name} test was not delivered.`); return `Test sent to ${name}.`;})}><Send size={16} />Send test</Button>
       <Button variant="outline" disabled={task.busy} aria-label={`Replace ${name} details`} onClick={() => setEditing(kind)}>Replace</Button>
       <Button variant="ghost" disabled={task.busy} aria-label={`Remove ${name}`} onClick={() => setRemoving(saved)}>Remove</Button>
      </div>}
    </li>;
   })}
  </ul>}
  <p id="notifications-notice" role="status" className={task.error ? 'warning' : 'management-notice'}>{task.error || task.message}</p>
  {removing && <ConfirmDialog description={`Remove ${kinds.find(item => item.kind === removing.kind)!.name}? Links already sent through it stop working. Waiting requests stay in Approvals.`} onCancel={() => setRemoving(undefined)}
   onConfirm={() => {const {kind, version} = removing; setRemoving(undefined); void run(async () => {await api.removeChannel(kind, version); return 'Removed.';});}} />}
 </section>;
}

function ChannelForm({kind, name, hint, replacing, busy, onSubmit, onCancel}: {
 kind: ChannelKind; name: string; hint: string; replacing: boolean; busy: boolean; onSubmit: (event: FormEvent<HTMLFormElement>) => void; onCancel: () => void;
}) {
 const [topic, setTopic] = useState('');
 const field = {required: true, autoComplete: 'off', spellCheck: false, autoCapitalize: 'none', 'aria-describedby': `${kind}-hint`} as const;
 return <form onSubmit={onSubmit} aria-label={`${name} details`}>
  <p id={`${kind}-hint`} className="hint">{hint}</p>
  {kind === 'telegram' && <><label htmlFor="telegram-token">Bot token</label><input id="telegram-token" name="bot_token" type="password" autoFocus {...field} />
   <label htmlFor="telegram-chat">Chat ID</label><input id="telegram-chat" name="chat_id" inputMode="text" pattern="-?[0-9]+" title="Numbers only, with a leading minus for groups" {...field} /></>}
  {kind === 'ntfy' && <><label htmlFor="ntfy-topic">Topic</label><div className="settings-row"><input id="ntfy-topic" name="topic" minLength={16} maxLength={64} pattern="[A-Za-z0-9_\-]+" title="At least 16 letters, numbers, dashes or underscores" autoFocus {...field} value={topic} onChange={event => setTopic(event.target.value)} />
   <Button type="button" variant="outline" onClick={() => setTopic('locker-' + crypto.randomUUID().replaceAll('-', ''))}>Generate</Button></div></>}
  {kind === 'webhook' && <><label htmlFor="webhook-url">Webhook URL</label><input id="webhook-url" name="url" type="url" placeholder="https://" autoFocus {...field} /></>}
  <p className="hint">Stored encrypted. {replacing ? 'Saving replaces the old details and turns off links already sent.' : 'It can’t be shown again after you save.'}</p>
  <div className="actions"><Button disabled={busy} data-primary>Save {name}</Button><Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button></div>
 </form>;
}
