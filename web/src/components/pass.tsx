import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Lock, LockOpen } from 'lucide-react';
import { glazeFor, glazes, keyBlank, keyCut } from '../../../src/pass';
import type { Agent } from '../lib/api';
import { useSession } from '../lib/session';
import { visibleText } from '../lib/review';
import { ago } from '../lib/management';
import { cn } from '../lib/utils';
import './pass.css';

export const glazeStyle = (order: number) => {
 const {base, deep, ink} = glazeFor(order);
 return {'--glaze': base, '--deep': deep, '--ink': ink} as CSSProperties;
};
/** Reads the agents the page already loaded, so a chip never adds a request of its own. */
export function useAgentOrder() {
 const {api} = useSession();
 const {data} = useQuery({queryKey: ['agents'], queryFn: ({signal}) => api.agents(signal), staleTime: Infinity});
 return (id: string | null | undefined) => id ? data?.agents.findIndex(agent => agent.id === id) ?? -1 : -1;
}
export function useNow(every = 1000) {
 const [now, setNow] = useState(Date.now());
 useEffect(() => {const timer = setInterval(() => setNow(Date.now()), every); return () => clearInterval(timer);}, [every]);
 return now;
}

/** A small tag in the agent's own colour. Without an agent it is plain. */
export function Chip({order, className, children}: {order: number; className?: string; children?: ReactNode}) {
 return <span aria-hidden="true" className={cn('chip', order < 0 && 'chip-plain', className)} style={order < 0 ? undefined : glazeStyle(order)}>{children}</span>;
}
export const activeToken = (agent: Agent) => agent.tokens.find(token => !token.revoked_at && token.expires_at > Date.now());

function tilt(event: PointerEvent<HTMLElement>) {
 if (event.pointerType !== 'mouse') return;
 const card = event.currentTarget, box = card.getBoundingClientRect();
 card.style.setProperty('--x', String((event.clientX - box.left) / box.width)); card.style.setProperty('--y', String((event.clientY - box.top) / box.height));
}
function level(event: PointerEvent<HTMLElement>) {event.currentTarget.style.removeProperty('--x'); event.currentTarget.style.removeProperty('--y');}

/** An agent's pass. It is glazed while the agent is on, and bare clay while it is off. */
export function Pass({name, line, note, order, cut, state, waiting = false, className, children}: {
 // `blank` is a pass that is still being made.
 name: ReactNode; line?: ReactNode; note?: ReactNode; order: number; cut?: string; state: string; waiting?: boolean; className?: string; children?: ReactNode;
}) {
 const on = state === 'enabled', off = !on && state !== 'blank';
 return <article className={cn('pass', className)} style={off ? undefined : glazeStyle(order)} onPointerMove={tilt} onPointerLeave={level}>
  <div className="pass-top"><span className="pass-slot" /><span className="led" data-led={waiting ? 'wait' : on ? 'on' : 'off'}>{waiting ? 'Waiting' : on ? 'On' : ({blank: 'Blank', revoked: 'Revoked'} as Record<string, string>)[state] ?? 'Off'}</span></div>
  <h3 className="pass-name">{name}</h3>
  {line && <p className="pass-line">{line}</p>}
  {note && <p className="pass-note">{note}</p>}
  {children}
  <svg className="pass-key" viewBox="0 0 292 68" aria-hidden="true"><path key={cut} className={cut && 'is-cut'} fillRule="evenodd" d={cut ? keyCut(cut) : keyBlank} /><path className="groove" d="M66 29H262" /></svg>
 </article>;
}
export function AgentPass({agent, order, waiting, name, children}: {agent: Agent; order: number; waiting?: boolean; name: ReactNode; children?: ReactNode}) {
 const token = activeToken(agent);
 return <Pass name={name} order={order} cut={agent.id} state={agent.status} waiting={waiting}
  line={visibleText(token?.label ?? (agent.description || 'No task yet'))} note={agent.last_seen ? 'Seen ' + ago(agent.last_seen) : 'Not seen yet'}>{children}</Pass>;
}

/** A saved key's value, which nobody can read back. */
export function Pins({on}: {on: boolean}) {
 return <div className="pins" role="img" aria-label={on ? 'Value sealed' : 'Off'}>{Array.from({length: 12}, (_, i) => <i key={i} />)}{on ? <Lock size={15} /> : <LockOpen size={15} />}</div>;
}

/** The vault. Each connected agent holds one bolt in the rim. */
export function Dial({state, orders, small = false}: {state: 'locked' | 'waiting' | 'paused'; orders: number[]; small?: boolean}) {
 return <div className={cn('dial', small && 'dial-small')} data-state={state} aria-hidden="true">
  <div className="dial-rim">{orders.slice(0, 12).map((order, i, all) => <i key={order} style={{...glazeStyle(order), '--turn': i / all.length * 360 + 'deg', '--wait': i * 60 + 'ms'} as CSSProperties} />)}</div>
  <div className="dial-face"><svg viewBox="0 0 48 48"><path className="shackle" d="M15 22v-5a9 9 0 0 1 18 0v5" /><rect x="11" y="21" width="26" height="19" rx="6" /><circle cx="24" cy="30.5" r="3" /></svg></div>
 </div>;
}

/** Time left, as a ring and as minutes and seconds. */
export function Countdown({from, until}: {from: number; until: number}) {
 const left = Math.max(0, until - useNow()), seconds = Math.ceil(left / 1000);
 return <span className="countdown" data-soon={seconds < 60 || undefined} title={'Expires ' + new Date(until).toLocaleTimeString()}>
  <svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="21" /><circle className="left" cx="24" cy="24" r="21" pathLength={1} style={{strokeDashoffset: 1 - left / Math.max(1, until - from)}} /></svg>
  <span>{seconds ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : 'Late'}</span>
 </span>;
}

export function Seal({kind}: {kind: 'approved' | 'denied'}) {
 return <span className="seal" data-kind={kind} aria-hidden="true">
  {kind !== 'denied' && <svg className="seal-bits" viewBox="-100 -100 200 200">{Array.from({length: 24}, (_, i) => <g key={i} transform={`rotate(${i * 15})`}><rect x="-3" y="-52" width="6" height="12" rx="3" fill={glazes[i % glazes.length].base} /></g>)}</svg>}
  <svg className="seal-mark" viewBox="0 0 48 48"><path d={kind === 'denied' ? 'M16 24H32' : 'M14 25l7 7 14-15'} pathLength={1} /></svg>
 </span>;
}

/** Holding replaces a second dialog. A press that lets go early does nothing. */
export function HoldButton({onHold, onPress, disabled, children}: {onHold: () => void; onPress: () => void; disabled?: boolean; children: ReactNode}) {
 const timer = useRef<ReturnType<typeof setTimeout>>(undefined), [holding, setHolding] = useState(false), [early, setEarly] = useState(false);
 useEffect(() => () => clearTimeout(timer.current), []);
 useEffect(() => {if (disabled) {clearTimeout(timer.current); setHolding(false);}}, [disabled]);
 function start() {
  if (disabled || holding) return;
  setHolding(true); setEarly(false);
  timer.current = setTimeout(() => {setHolding(false); navigator.vibrate?.(15); onHold();}, 700);
 }
 function stop() {if (holding) {clearTimeout(timer.current); setHolding(false); setEarly(true);}}
 const press = (key: string) => key === ' ' || key === 'Enter';
 return <button type="button" className="button hold" data-holding={holding || undefined} disabled={disabled}
  onPointerDown={event => {if (event.button === 0) start();}} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} onBlur={stop} onContextMenu={event => event.preventDefault()}
  onKeyDown={event => {if (press(event.key)) {event.preventDefault(); if (!event.repeat) start();}}} onKeyUp={event => {if (press(event.key)) {event.preventDefault(); stop();}}}
  // Assistive technology clicks without a pointer or a key. Ask in a dialog instead.
  onClick={event => {if (event.detail === 0) onPress();}}><span>{early && !holding ? 'Keep holding' : children}</span></button>;
}
