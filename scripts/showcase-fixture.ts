// Seeds a throwaway in-memory locker for screenshots. Never a configured locker.
import { Response as RuntimeResponse } from 'miniflare';
import { database, bearer } from '../tests/helpers';
import { createAgent, issueToken, replaceGrants, setAgentStatus } from '../src/agents';
import { authenticate } from '../src/auth';
import { submitWrite } from '../src/file-actions';
import { saveChannel } from '../src/notifications';
import { saveSecret } from '../src/secrets';
import { bytes } from '../src/security';

const key = () => crypto.randomUUID();
const minute = 60000;

export async function showcase(origin: string) {
 const links = new Map<string, string>();
 const demo = await database(true, true, async request => {
  if (request.url.startsWith('https://hooks.example.com/')) {
   const body = await request.json() as {approval_id?: string; url?: string};
   if (body.approval_id && body.url) links.set(body.approval_id, body.url);
  }
  return RuntimeResponse.json({ok: true});
 }, origin);
 const owner = demo.context();
 await demo.db.prepare("INSERT OR IGNORE INTO approval_rules VALUES('ask-delete','file.delete','/',NULL,1,0)").run();

 const secret = (name: string, host: string, extra = {}) => saveSecret(owner, {name, value: 'disposable-showcase-value', hosts: [host], injection_header: 'Authorization', scheme: 'bearer', ...extra});
 const stripe = await secret('stripe-live', 'api.stripe.com'), resend = await secret('resend-mail', 'api.resend.com');
 const github = await secret('github-releases', 'api.github.com'); await secret('openweather', 'api.openweathermap.org', {enabled: false, injection_header: 'X-Api-Key', scheme: 'plain'});

 async function pass(name: string, description: string, task: string, prefixes: [string, boolean][], secrets: {id: string}[], enabled = true) {
  const agent = await createAgent(owner, name, description), issued = await issueToken(owner, agent.id, task);
  await replaceGrants(owner, agent.id, 1, prefixes.map(([prefix, edit]) => ({prefix, read: true, write: edit, delete: edit})), secrets.map(item => ({secret_id: item.id, read: true as const})));
  if (enabled) await setAgentStatus(owner, agent.id, 'enabled');
  return {...agent, name, token: issued.token, context: async () => demo.context(await authenticate(owner, bearer(issued.token, origin + '/api/v1/files'), false))};
 }
 const claude = await pass('Claude Code', 'Ships the website and its release notes.', 'Prepare the March release', [['/website/', true], ['/brand/', false]], [github, resend]);
 const codex = await pass('Codex', 'Fixes bugs and writes tests.', 'Fix the checkout bug', [['/website/', true]], [stripe]);
 const cursor = await pass('Cursor', 'Pairs with me in the editor.', 'Pairing session', [['/website/', false]], []);
 const travel = await pass('Travel planner', 'Plans the Lisbon trip.', 'Book Lisbon', [['/travel/', true]], [], false);

 const write = async (agent: Awaited<ReturnType<typeof pass>> | null, path: string, text: string, revision: string | null = null) =>
  submitWrite(agent ? await agent.context() : owner, path, bytes(text), path.endsWith('.md') ? 'text/markdown' : 'text/plain', revision, key());
 const notes = await write(claude, '/website/Release notes.md', '# March release\n\nEverything that changed since February.\n\n## New\n\n- Faster file previews\n- One-tap approvals on your phone\n- Passes for every agent\n\n## Fixed\n\n- Checkout no longer drops the discount code\n');
 const old = await write(claude, '/website/old-homepage.html', '<h1>Old homepage</h1>');
 for (const [path, text] of [['/brand/Voice guide.md', '# Voice\n\nPlain words. Short sentences.\n'], ['/travel/Lisbon.md', '# Lisbon\n\nFour days in April.\n'], ['/Household.txt', 'Boiler service: 14 January\n']]) await write(null, path, text);
 await write(codex, '/website/checkout.test.ts', "it('keeps the discount code', () => {});\n");

 // A believable last hour. Move the seeding itself to earlier today, then put the append-only guard back.
 await demo.db.prepare('DROP TRIGGER audit_no_update').run();
 await demo.db.prepare('UPDATE audit_events SET timestamp=timestamp-?').bind(190 * minute).run();
 await demo.db.prepare("CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT,'append_only'); END").run();
 const now = Date.now(), rows: [number, typeof claude, string, string, string, string, string][] = [
  [57, cursor, 'file.read', '/website/Release notes.md', 'allow', 'read', 'read'], [55, cursor, 'files.search', '/website/', 'allow', 'searched', 'searched'],
  [49, codex, 'files.list', '/website/', 'allow', 'listed', 'listed'], [48, codex, 'file.read', '/website/checkout.test.ts', 'allow', 'read', 'read'],
  [47, codex, 'file.read', '/website/Release notes.md', 'allow', 'read', 'read'], [41, claude, 'files.list', '/website/', 'allow', 'listed', 'listed'],
  [40, claude, 'file.read', '/brand/Voice guide.md', 'allow', 'read', 'read'], [33, cursor, 'file.read', '/website/checkout.test.ts', 'allow', 'read', 'read'],
  [26, cursor, 'file.read', '/Household.txt', 'deny', 'denied', 'access_denied'], [21, codex, 'file.write', '/website/checkout.test.ts', 'allow', 'written', 'written'],
  [20, codex, 'file.read', '/website/checkout.test.ts', 'allow', 'read', 'read'], [14, claude, 'file.read', '/website/Release notes.md', 'allow', 'read', 'read'],
  [12, claude, 'file.write', '/website/Release notes.md', 'allow', 'written', 'written'], [9, cursor, 'files.search', '/website/', 'allow', 'searched', 'searched'],
  [6, codex, 'files.list', '/website/', 'allow', 'listed', 'listed'], [4, claude, 'file.read', '/brand/Voice guide.md', 'allow', 'read', 'read'], [2, cursor, 'file.read', '/website/Release notes.md', 'allow', 'read', 'read'],
 ];
 await demo.db.batch(rows.map(([ago, agent, operation, target, decision, result, reason]) => demo.db.prepare(`INSERT INTO audit_events(timestamp,request_id,actor_kind,agent_id,actor_name,operation,target,decision,result,reason_code,metadata)
  VALUES(?,?,'agent',?,?,?,?,?,?,?,?)`).bind(now - ago * minute, key(), agent.id, agent.name, operation, target, decision, result, reason, decision === 'deny' ? '{"denied_by":"no_grant"}' : '{}')));
 await saveChannel(owner, 'webhook', {expected_version: 0, enabled: true, config: {url: 'https://hooks.example.com/showcase'}}, key());

 /** Agents ask through HTTP, so the real notification and link code runs. */
 async function knock(agent: Awaited<ReturnType<typeof pass>>, route: string, init: RequestInit) {
  const response = await fetch(origin + '/api/v1/' + route, {...init, headers: {authorization: 'Bearer ' + agent.token, 'idempotency-key': key(), ...init.headers}});
  if (response.status !== 202) throw new Error(`Expected a waiting request, got ${response.status}`);
  const action = await response.json() as {id: string; approval_id: string};
  for (let tries = 0; !links.has(action.approval_id); tries++) {if (tries > 100) throw new Error('No review link arrived'); await new Promise(resolve => setTimeout(resolve, 50));}
  return {...action, url: links.get(action.approval_id)!};
 }
 const send = () => knock(claude, 'proxy/requests', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({secret: 'resend-mail', url: 'https://api.resend.com/emails', method: 'POST',
  headers: {'content-type': 'application/json'}, body_text: JSON.stringify({to: 'team@example.com', subject: 'March release', text: 'The release notes are ready for a final look.'}, null, 2)})});
 const remove = () => knock(claude, 'files/content?' + new URLSearchParams({path: '/website/old-homepage.html'}), {method: 'DELETE', headers: {'if-match': `"${old.result_revision}"`}});
 return {...demo, owner, agents: {claude, codex, cursor, travel}, notes, send, remove};
}
