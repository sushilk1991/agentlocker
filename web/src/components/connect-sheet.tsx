import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Check, Copy, Plug, SquareTerminal, MousePointer2, Terminal } from 'lucide-react';
import { toast } from 'sonner';
import { clientEntry, type ClientName } from '../../../packages/cli/src/client-config';
import { useSession } from '../lib/session';
import { visibleText } from '../lib/review';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { Pass, Seal } from './pass';

const clients: Record<ClientName, {name: string; icon: typeof Plug; where: string}> = {
 claude: {name: 'Claude Code', icon: Terminal, where: 'Save this as .mcp.json in your project.'},
 codex: {name: 'Codex', icon: SquareTerminal, where: 'Add this to ~/.codex/config.toml.'},
 cursor: {name: 'Cursor', icon: MousePointer2, where: 'Save this as .cursor/mcp.json in your project.'},
 generic: {name: 'Another agent', icon: Plug, where: 'Use this in any client that speaks MCP over HTTP.'},
};
const day = 86400000;

/** Names are unique, so offer one that is free. */
const spare = (name: string, names: string[]) => {let next = name; for (let i = 2; names.includes(next); i++) next = `${name} ${i}`; return next;};
function Snippet({label, id, children}: {label: string; id?: string; children: string}) {
 const {api} = useSession(), [copied, setCopied] = useState(false);
 async function copy() {
  try {await navigator.clipboard.writeText(children); if (api.active) setCopied(true);}
  catch {if (api.active) toast.error('Clipboard unavailable. Select the text and copy it.');}
 }
 return <div className="snippet"><pre id={id}>{children}</pre>
  <Button type="button" variant="outline" aria-label={copied ? label + ' copied' : 'Copy ' + label} onClick={() => void copy()}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? 'Copied' : 'Copy'}</Button></div>;
}

/** Make an agent, share one folder with it, issue a token and turn it on. Each step is an ordinary owner call. */
export function ConnectSheet({names, pending, close}: {names: string[]; pending: number; close: () => void}) {
 const {api} = useSession(), queries = useQueryClient();
 const [client, setClient] = useState<ClientName>('claude'), [typed, setName] = useState<string>();
 const [access, setAccess] = useState<'read' | 'edit'>('read'), [folder, setFolder] = useState('/projects/');
 const [busy, setBusy] = useState(false), [error, setError] = useState(''), [issued, setIssued] = useState<{id: string; token: string}>();
 // A retry continues with the agent that was already made.
 const made = useRef<{id: string; name: string}>(undefined);
 const [order] = useState(names.length);
 const name = typed ?? (client === 'generic' ? '' : spare(clients[client].name, names));
 const hello = useQuery({queryKey: ['agents'], queryFn: ({signal}) => api.agents(signal), enabled: !!issued, staleTime: Infinity,
  refetchInterval: query => issued && !query.state.data?.agents.find(agent => agent.id === issued.id)?.last_seen ? 2500 : false});
 const connected = !!issued && !!hello.data?.agents.find(agent => agent.id === issued.id)?.last_seen;

 // Show the key being cut, and the seal when the agent arrives.
 const top = useRef<HTMLDivElement>(null);
 useEffect(() => {if (issued) top.current?.scrollIntoView({block: 'end'});}, [issued, connected]);
 async function connect(event: FormEvent<HTMLFormElement>) {
  event.preventDefault(); if (busy) return;
  const fields = new FormData(event.currentTarget); setBusy(true); setError(''); setName(name);
  try {
   if (made.current?.name !== name) made.current = {id: (await api.createAgent(name, '')).id, name};
   const {id} = made.current, {version} = await api.grants(id, new AbortController().signal), edit = access === 'edit';
   await api.saveGrants(id, version, [{prefix: folder, read: true, write: edit, delete: edit, expires_at: null}], []);
   // The agent stays off until its folder and token are saved.
   const {token} = await api.issueToken(id, String(fields.get('task')), Number(fields.get('days')) * day);
   await api.setAgentStatus(id, 'enabled');
   if (api.active) setIssued({id, token});
  } catch (error) {
   if (api.active) setError(visibleText(error instanceof Error ? error.message : 'Could not connect.') + (made.current ? ' The agent is saved and still off. Fix this and try again.' : ''));
  } finally {if (api.active) {setBusy(false); void queries.invalidateQueries({queryKey: ['agents']}); void queries.invalidateQueries({queryKey: ['overview']});}}
 }
 const config = clientEntry(client, location.origin);
 return <Dialog open onOpenChange={open => {if (!open && !busy) close();}}><DialogContent className="connect" busy={busy}>
  <div className="connect-pass" ref={top}><Pass name={<bdi>{visibleText(name) || 'New agent'}</bdi>} order={order} cut={issued?.id} state={issued ? 'enabled' : 'blank'}
   line={`Can ${access} ${visibleText(folder)}`} note={connected ? 'Seen just now' : issued ? 'Key cut. Waiting for hello.' : 'A blank, ready to cut'} /></div>
  <div className="connect-body">
  {!issued ? <>
   <DialogTitle>Connect an agent</DialogTitle><DialogDescription>It gets its own pass. You choose what the pass opens.</DialogDescription>
   <form onSubmit={connect}>
    <fieldset className="client-tiles" disabled={busy}><legend className="sr-only">Which agent?</legend>{(Object.keys(clients) as ClientName[]).map(key => {
     const {name, icon: Icon} = clients[key];
     return <label key={key}><input type="radio" name="client" value={key} checked={client === key} onChange={() => {setClient(key); setName(undefined);}} /><Icon size={22} />{name}</label>;
    })}</fieldset>
    <div className="form-grid"><div><label htmlFor="connect-name">Name on the pass</label><input id="connect-name" required maxLength={100} autoComplete="off" value={name} onChange={event => setName(event.target.value)} /></div>
     <div><label htmlFor="connect-task">Task</label><input id="connect-task" name="task" required maxLength={100} autoComplete="off" placeholder="Fix the checkout bug" /></div></div>
    <label htmlFor="connect-folder">Folder it can open</label><input id="connect-folder" required pattern="/(.*/)?" title="Start and end with a slash" spellCheck={false} autoComplete="off" value={folder} onChange={event => setFolder(event.target.value)} />
    {folder === '/' && <p className="warning">This opens every file in your locker.</p>}
    <div className="form-grid"><fieldset className="choice" disabled={busy}><legend>What it can do</legend>{(['read', 'edit'] as const).map(value =>
      <label key={value}><input type="radio" name="access" checked={access === value} onChange={() => setAccess(value)} />{value === 'read' ? 'Read' : 'Read and edit'}</label>)}</fieldset>
     <div><label htmlFor="connect-days">Pass lasts</label><select id="connect-days" name="days" defaultValue="7"><option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option></select></div></div>
    {pending > 0 && <p className="hint">Changing access cancels {pending === 1 ? 'the request' : 'the ' + pending + ' requests'} waiting for you. The agent can ask again.</p>}
    {error && <p role="alert" className="warning">{error}</p>}
    <div className="actions"><Button data-primary disabled={busy}>{busy ? 'Cutting the key…' : 'Make the pass'}</Button></div>
   </form>
  </> : connected ? <div className="connect-done" role="status"><Seal kind="approved" /><DialogTitle>{visibleText(name)} is in</DialogTitle><DialogDescription>It said hello just now. You’ll see everything it opens.</DialogDescription>
    <div className="actions"><Button data-primary onClick={close}>Done</Button><Button variant="outline" asChild><Link to={'/agents/' + issued.id}>See its pass</Link></Button></div></div>
  : <>
   <DialogTitle>Hand over the key</DialogTitle><DialogDescription>This key is shown once. Closing this sheet clears it.</DialogDescription>
   <ol className="connect-steps">
    <li><h3>Set the key where {client === 'generic' ? 'the agent' : clients[client].name} starts</h3><Snippet label="key" id="connect-token">{`export ${config.variable}='${issued.token}'`}</Snippet></li>
    <li><h3>{clients[client].where}</h3><Snippet label="config">{config.text}</Snippet></li>
    <li><h3>Start it and ask for a file</h3><p className="hello" role="status"><span className="led" data-led="wait">Listening</span>This changes the moment it says hello.</p></li>
   </ol>
   <div className="actions"><Button variant="outline" onClick={close}>I’ve saved the key</Button></div>
  </>}
  </div>
 </DialogContent></Dialog>;
}
