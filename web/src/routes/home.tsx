import { useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useOutletContext } from 'react-router-dom';
import { ChevronRight, Plus } from 'lucide-react';
import type { Agent, Approval, AuditEvent, Overview } from '../lib/api';
import { useSession } from '../lib/session';
import { visibleText } from '../lib/review';
import { ActivityFeed, useActivityRefresh } from '../components/activity-feed';
import { activeToken, AgentPass, Dial, glazeStyle, Pins, useNow } from '../components/pass';
import { RequestCard } from '../components/request-card';
import { Skeleton } from '../components/ui/skeleton';
import { Button } from '../components/ui/button';
import './home.css';

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export default function Home() {
 const {api, keysEnabled} = useSession(), {overview, visible, paused} = useOutletContext<{overview?: Overview; visible: boolean; paused: boolean}>();
 const agents = useQuery({queryKey: ['agents'], queryFn: ({signal}) => api.agents(signal)});
 const waiting = useQuery({queryKey: ['approvals', keysEnabled, 'pending', 0, overview?.pending_version], queryFn: ({signal}) => api.approvals('pending', 0, signal), enabled: visible && !!overview?.pending_count, placeholderData: keepPreviousData});
 const feed = useQuery({queryKey: ['activity', 'home'], queryFn: ({signal}) => api.audit('feed=true&limit=100', null, signal)});
 useActivityRefresh();
 // A card stays from the moment its decision is sent until the owner moves on,
 // whatever polling brings. A decided request is never offered again.
 const [pinned, setPinned] = useState<Approval>(), [settled, setSettled] = useState<string[]>([]);
 const queue = overview?.pending_count ? waiting.data?.approvals.filter(item => item.expires_at > Date.now() && !settled.includes(item.approval_id)) ?? [] : [];
 const current = pinned ?? queue[0];
 const others = queue.filter(item => item.approval_id !== current?.approval_id).length;

 const list = agents.data?.agents ?? [], live = list.filter(agent => agent.status !== 'revoked');
 const connected = list.filter(agent => agent.status === 'enabled' && activeToken(agent));
 const knocking = !!overview?.pending_count;
 const state = paused ? 'paused' : knocking ? 'waiting' : 'locked';
 const asker = queue[0] && visibleText(queue[0].agent_name);
 return <div className="home" data-asking={!!current || undefined}>
  <section className="home-hero" aria-label="Locker status">
   <Dial state={state} orders={connected.map(agent => list.indexOf(agent))} />
   <div><h2>{paused ? 'Paused' : knocking ? <>{asker ? <bdi>{asker}</bdi> : 'An agent'} is knocking</> : 'Protected'}</h2>
    <p role="status">{paused ? <>Maintenance mode is on. No agent can get in. <Link className="text-link" to="/settings">Turn it off</Link></>
     : !agents.data ? 'Checking on your agents' : <>{plural(connected.length, 'agent')} connected{knocking ? ` · ${overview.pending_count} waiting for you` : connected.length ? ' · nothing waiting' : ''}</>}</p></div>
  </section>
  {current && <RequestCard key={current.approval_id} item={current} more={others} onPin={() => setPinned(current)} onDecided={() => setSettled(ids => [...ids, current.approval_id])} onDone={() => setPinned(undefined)} />}
  {agents.error && <p role="alert" className="warning">{visibleText(agents.error.message)} <Button variant="outline" onClick={() => void agents.refetch()}>Reload agents</Button></p>}
  <section className="home-passes" aria-labelledby="passes-title">
   <div className="home-heading"><h2 id="passes-title">Passes</h2><Link to="/agents">All agents <ChevronRight size={16} /></Link></div>
   {agents.isPending ? <Skeleton /> : <div className="pass-row">
    {live.map(agent => <AgentPass key={agent.id} agent={agent} order={list.indexOf(agent)} waiting={queue.some(item => item.agent_name === agent.name)}
     name={<Link className="pass-link" to={'/agents/' + agent.id}><bdi>{visibleText(agent.name)}</bdi></Link>} />)}
    <Link className="pass-blank" to="/agents?connect=1"><Plus /><span>Connect an agent<small>Claude Code, Codex, Cursor or another</small></span></Link>
   </div>}
  </section>
  {keysEnabled && !paused && <Plates />}
  <Pulse events={feed.data?.events ?? []} agents={list} />
  <section className="home-recent" aria-labelledby="recent-title">
   <div className="home-heading"><h2 id="recent-title">Lately</h2><Link to="/activity">See all <ChevronRight size={16} /></Link></div>
   {feed.isPending && <Skeleton />}{feed.error && !paused && <p role="alert" className="warning">{visibleText(feed.error.message)}</p>}
   {feed.data && !feed.data.events.length && <p>Every read, change and refusal will show up here.</p>}
   <ActivityFeed recent events={feed.data?.events.slice(0, 7) ?? []} />
  </section>
 </div>;
}

function Plates() {
 const {api} = useSession();
 const keys = useInfiniteQuery({queryKey: ['keys'], initialPageParam: null as string | null, queryFn: ({pageParam, signal}) => api.keys(pageParam, signal), getNextPageParam: page => page.cursor ?? undefined});
 const saved = keys.data?.pages[0].secrets ?? [];
 if (!saved.length) return null;
 return <section aria-labelledby="keys-title" className="home-keys">
  <div className="home-heading"><h2 id="keys-title">Keys in the vault</h2><Link to="/secrets">All keys <ChevronRight size={16} /></Link></div>
  <div className="plates">{saved.slice(0, 4).map(key => <article key={key.id} className={'plate' + (key.enabled ? '' : ' is-off')}>
   <h3><bdi>{visibleText(key.name)}</bdi></h3><Pins on={key.enabled} /><p>{visibleText(key.hosts[0])}{key.hosts.length > 1 && ` and ${key.hosts.length - 1} more`}</p>
  </article>)}</div>
 </section>;
}
const steps = 30, span = 60 * 60000;
/** The last hour as a step sequencer: one lane per agent, two minutes per pad. */
function Pulse({events, agents}: {events: AuditEvent[]; agents: Agent[]}) {
 const now = useNow(30000), start = now - span;
 const lanes = agents.map((agent, order) => {
  const mine = events.filter(event => event.agent_id === agent.id && event.timestamp > start);
  const pads = Array.from({length: steps}, () => ({count: 0, refused: false}));
  for (const event of mine) {
   const pad = pads[Math.min(steps - 1, Math.floor((event.timestamp - start) / span * steps))];
   pad.count++; pad.refused ||= event.decision === 'deny';
  }
  return {agent, order, pads, total: mine.length, refused: mine.filter(event => event.decision === 'deny').length};
 }).filter(lane => lane.total || lane.agent.status === 'enabled');
 if (!lanes.length) return null;
 return <section className="home-pulse" aria-labelledby="pulse-title">
  <div className="home-heading"><h2 id="pulse-title">Last hour</h2></div>
  <div className="pulse"><ul>{lanes.map(({agent, order, pads, total, refused}) => <li key={agent.id} style={glazeStyle(order)}>
   <span className="pulse-name"><bdi>{visibleText(agent.name)}</bdi><small>{total ? plural(total, 'action') : 'Quiet'}{refused > 0 && <b> · {refused} refused</b>}</small></span>
   <span className="pads" aria-hidden="true">{pads.map((pad, i) => <i key={i} data-hit={pad.refused ? 'refused' : pad.count ? Math.min(3, pad.count) : undefined} />)}</span>
  </li>)}</ul>
  <p className="pulse-scale" aria-hidden="true"><span>1 hour ago</span><span>30 min</span><span>Now</span></p></div>
 </section>;
}
