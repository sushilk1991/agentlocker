import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { newLink, signLink, readLink, type Link } from '../src/approval-links';
import { setAgentStatus } from '../src/agents';
import { decideApproval, reviewApproval, sweepActions } from '../src/approvals';
import { gateFileRead } from '../src/file-read-actions';
import { submitDelete, submitWrite } from '../src/file-actions';
import { deliverApproval, readNotifications, removeChannel, saveChannel, testChannel } from '../src/notifications';
import { submitProxy } from '../src/proxy';
import { bytes, open, sha, visibleText } from '../src/security';
import { glazeFor, keyCut } from '../src/pass';
import { reveal } from '../web/src/lib/review-diff';
import { askEverywhere, database } from './helpers';
import { approve, CANARY, key, requestFor, setupAgent, writeFile } from './approval-helpers';

const origin = 'https://locker.example.com';
const webhook = 'https://hooks.example.com/services/webhook-path-canary?key=webhook-query-canary';
const botToken = '123456789:telegram-token-canary-abcdefghijk', chat = '-1009876543210', topic = 'ntfy-topic-canary-0123456789';
let f: Awaited<ReturnType<typeof database>>, agent: Awaited<ReturnType<typeof setupAgent>>;
// Nothing in this file may reach the network. Background deliveries land here.
const network = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ok: true}));
const waited: Promise<unknown>[] = [];
const settle = async () => {while (waited.length) await waited.shift();};
type Sent = {url: string; body: any; init: RequestInit};
const recorder = (reply: () => Response = () => Response.json({ok: true})) => {
 const sent: Sent[] = [];
 return {sent, fetch: (async (url: string, init: RequestInit) => {sent.push({url, init, body: JSON.parse(String(init.body))}); return reply();}) as unknown as typeof fetch};
};
const save = async (kind: string, config?: Record<string,string>, enabled = true) => {
 const version = await f.db.prepare('SELECT version FROM notification_channels WHERE kind=?').bind(kind).first<number>('version') ?? 0;
 return saveChannel(f.context(), kind, {expected_version: version, enabled, ...(config ? {config} : {})}, key());
};
async function ask(kind: 'delete' | 'replace' | 'proxy' = 'delete') {
 if (kind === 'proxy') return submitProxy(agent.c, requestFor(agent.secret), key());
 const path = '/mine/' + key(), file = await writeFile(f, path);
 return kind === 'delete' ? submitDelete(agent.c, path, file.result_revision!, key())
  : submitWrite(agent.c, path, bytes('replacement'), 'text/plain', file.result_revision!, key());
}
/** The link the owner received when the request was submitted. */
async function linkFor(action: {approval_id: string | null}) {
 await settle();
 const bodies = network.mock.calls.filter(([url]) => url.startsWith('https://hooks.')).map(([, init]) => JSON.parse(String(init.body)));
 return String(bodies.find(body => body.approval_id === action.approval_id).url);
}
async function call(url: string, init: RequestInit = {}) {
 const background: Promise<unknown>[] = [];
 const response = await worker.fetch(new Request(url, init), f.env, {waitUntil: (p: Promise<unknown>) => {background.push(p);}} as unknown as ExecutionContext);
 await Promise.all(background); return response;
}
const buttons = (html: string) => Object.fromEntries([...html.matchAll(/action="(\/review\/[^"]+)"><input type="hidden" name="digest" value="([0-9a-f]{64})"><button class="(approve|deny)"/g)]
 .map(([, action, digest, name]) => [name, {url: origin + action, digest}])) as Record<'approve' | 'deny', {url: string; digest: string}>;
const post = (url: string, digest: string, headers: Record<string,string> = {origin}) =>
 call(url, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded', ...headers}, body: new URLSearchParams({digest})});
const stateOf = (id: string) => f.db.prepare('SELECT a.status,p.state FROM actions a JOIN approvals p ON p.action_id=a.id WHERE p.id=?').bind(id).first<{status: string; state: string}>();
const tables = async () => {
 const names = (await f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite%' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'file_fts%' ORDER BY name").all<{name: string}>()).results.map(row => row.name);
 return Object.fromEntries(await Promise.all(names.map(async name => [name, (await f.db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all().catch(() => f.db.prepare(`SELECT * FROM "${name}"`).all())).results])));
};

beforeEach(async () => {await settle(); network.mockClear();});
beforeAll(async () => {
 vi.stubGlobal('fetch', network);
 f = await database(); agent = await setupAgent(f);
 agent.c.ctx = {waitUntil: (p: Promise<unknown>) => {waited.push(p);}} as unknown as ExecutionContext; await askEverywhere(f.db);
 await save('webhook', {url: webhook});
});
afterAll(async () => {await settle(); vi.unstubAllGlobals(); await f?.runtime.dispose();});

describe('notification channels', () => {
 it('seals every destination and never returns, logs or stores it in plaintext', async () => {
  await save('telegram', {bot_token: botToken, chat_id: chat}); await save('ntfy', {topic});
  const r = recorder(); for (const kind of ['webhook','telegram','ntfy']) expect(await testChannel(f.context(), kind, key(), r.fetch)).toEqual({sent: true, result: 'sent'});
  expect(r.sent.map(s => s.url)).toEqual([webhook, `https://api.telegram.org/bot${botToken}/sendMessage`, 'https://ntfy.sh/']);
  const listed = await readNotifications(f.context());
  expect(listed.channels.map(({kind, enabled, last_result}) => ({kind, enabled, last_result}))).toEqual(['ntfy','telegram','webhook'].map(kind => ({kind, enabled: true, last_result: 'sent'})));
  const stored = JSON.stringify([listed, await tables()]);
  for (const canary of ['webhook-path-canary','webhook-query-canary','hooks.example.com','telegram-token-canary','9876543210','ntfy-topic-canary']) expect(stored.includes(canary), canary).toBe(false);
  const row = await f.db.prepare("SELECT * FROM notification_channels WHERE kind='ntfy'").first<Record<string, any>>();
  expect(JSON.parse(await open(f.env, 'notification.config', 'ntfy', row!.value_version, row!.encrypted_config, row!.nonce, row!.key_version))).toEqual({topic});
  await expect(open(f.env, 'notification.config', 'telegram', row!.value_version, row!.encrypted_config, row!.nonce, row!.key_version)).rejects.toHaveProperty('code', 'encrypted_record_unavailable');
  await removeChannel(f.context(), 'telegram', 1, key()); await removeChannel(f.context(), 'ntfy', 1, key());
 });
 it.each([
  ['webhook', {url: 'http://hooks.example.com/a'}], ['webhook', {url: 'https://127.0.0.1/a'}], ['webhook', {url: 'https://localhost/a'}],
  ['webhook', {url: 'https://user:pw@hooks.example.com/a'}], ['webhook', {url: 'https://hooks.example.com:8443/a'}], ['webhook', {url: 'https://hooks.example.com/#a'}],
  ['webhook', {url: origin + '/mcp'}], ['webhook', {url: webhook, extra: 'x'}], ['webhook', {}],
  ['telegram', {bot_token: 'short', chat_id: chat}], ['telegram', {bot_token: botToken + '/../x', chat_id: chat}], ['telegram', {bot_token: botToken, chat_id: '@public_channel'}],
  ['ntfy', {topic: 'approvals'}], ['ntfy', {topic: 'has spaces and more'}], ['ntfy', {topic: 'a'.repeat(65)}],
 ])('refuses an unsafe %s destination without echoing it', async (kind, config) => {
  const failure = await save(kind, config as unknown as Record<string,string>).catch(error => error);
  expect(failure).toMatchObject({status: 400}); for (const value of Object.values(config)) expect(failure.message.includes(value)).toBe(false);
 });
 it('uses versions, needs the owner, and can turn off without the sealing key', async () => {
  const current = (await readNotifications(f.context())).channels[0];
  await expect(saveChannel(f.context(), 'webhook', {expected_version: current.version - 1, enabled: false}, key())).rejects.toMatchObject({code: 'version_conflict', status: 409});
  await expect(saveChannel(agent.c, 'webhook', {expected_version: current.version, enabled: false}, key())).rejects.toHaveProperty('code', 'forbidden');
  await expect(readNotifications(agent.c)).rejects.toHaveProperty('code', 'forbidden');
  await expect(testChannel(agent.c, 'webhook', key())).rejects.toHaveProperty('code', 'forbidden');
  const rotated = {...f.context(), env: {...f.env, LOCKER_ENCRYPTION_KEY: btoa('z'.repeat(32)), ENCRYPTION_KEY_VERSION: '9'}};
  expect(await saveChannel(rotated, 'webhook', {expected_version: current.version, enabled: false}, key())).toMatchObject({enabled: false});
  expect(await save('webhook')).toMatchObject({enabled: true});
 });
 it('leaves waiting requests valid when a channel changes', async () => {
  const action = await ask(); await save('webhook', {url: webhook});
  expect(await reviewApproval(f.context(), action.approval_id!)).toMatchObject({status: 'pending'});
 });
 it('records failures by status only, without upstream text or the destination', async () => {
  const leak = () => new Response(botToken + webhook, {status: 401});
  expect(await testChannel(f.context(), 'webhook', key(), recorder(leak).fetch)).toEqual({sent: false, result: 'http_401'});
  expect(await testChannel(f.context(), 'webhook', key(), (() => Promise.reject(new Error(webhook))) as unknown as typeof fetch)).toEqual({sent: false, result: 'unreachable'});
  expect(await testChannel(f.context(), 'webhook', key(), recorder(() => new Response(null, {status: 302, headers: {location: 'https://elsewhere.example.com'}})).fetch)).toEqual({sent: false, result: 'http_302'});
  const audit = JSON.stringify((await f.db.prepare("SELECT * FROM audit_events WHERE operation LIKE 'notification%'").all()).results);
  expect(audit.includes('canary')).toBe(false); expect(audit).toContain('http_401');
 });
});

describe('notification delivery', () => {
 it('notifies once per new request from every gated path, and never for a replay or an ungated call', async () => {
  const {c} = agent;
  try {
   await f.db.prepare("INSERT INTO approval_rules VALUES('ask-read','file.read','/mine/gated/',NULL,1,0)").run();
   const read = await writeFile(f, '/mine/gated/' + key()), once = key(), request = requestFor(agent.secret);
   const first = await submitProxy(c, request, once); await submitProxy(c, request, once);
   await gateFileRead(c, 'file.read', read.path ?? (await f.db.prepare("SELECT path FROM files WHERE path LIKE '/mine/gated/%'").first<string>('path'))!, key());
   const path = '/mine/' + key(), created = await submitWrite(c, path, bytes('new'), 'text/plain', null, key());
   const gone = await submitDelete(c, path, created.result_revision!, key());
   await submitProxy({...f.context(), ctx: c.ctx}, requestFor(agent.secret), key());
   expect(waited).toHaveLength(3); await settle(); expect(network).toHaveBeenCalledTimes(3);
   const bodies = network.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
   expect(bodies.map(body => body.operation).sort()).toEqual(['file.delete','file.read','proxy.request']);
   expect(bodies.find(body => body.operation === 'proxy.request')).toMatchObject({type: 'approval.requested', approval_id: first.approval_id, agent: agent.a.name});
   expect(bodies.find(body => body.operation === 'file.delete')).toMatchObject({approval_id: gone.approval_id, target: path});
   for (const [, init] of network.mock.calls) expect(init).toMatchObject({redirect: 'manual', method: 'POST', signal: expect.any(AbortSignal)});
   expect(JSON.stringify(bodies).includes(CANARY)).toBe(false); expect(JSON.stringify(bodies)).not.toContain('hello');
  } finally {await f.db.prepare("DELETE FROM approval_rules WHERE id='ask-read'").run();}
 });
 it('keeps the request when delivery fails and stores only the nonce hash', async () => {
  network.mockRejectedValueOnce(new Error('down')); const action = await ask();
  expect(await stateOf(action.approval_id!)).toEqual({status: 'pending', state: 'pending'});
  const url = await linkFor(action), nonce = url.split('.').at(-2)!, dump = JSON.stringify(await tables());
  expect(dump.includes(nonce)).toBe(false); expect(dump.includes(await sha(nonce))).toBe(true); expect(dump.includes(url.split('/review/')[1])).toBe(false);
 });
 it('stops a delivery that was in flight when its channel was removed and created again', async () => {
  const channel = () => f.db.prepare("SELECT * FROM notification_channels WHERE kind='webhook'").first<{kind: string; version: number; nonce: string; last_result: string | null}>();
  const recreate = async (url: string) => {await removeChannel(f.context(), 'webhook', (await channel())!.version, key()); await save('webhook', {url});}, replacement = 'https://hooks.example.com/replacement';
  const links = async () => (await f.db.prepare('SELECT * FROM approval_links WHERE approval_id=? AND used_at IS NULL AND revoked_at IS NULL').bind(action.approval_id).all()).results;
  await recreate(webhook); const action = await ask(); await settle();
  const old = (await channel())!; expect(old.version).toBe(1);
  // The delivery has read the old channel. The owner replaces it just before the link is stored.
  const inFlight = recorder(), c = {...agent.c, env: {...f.env, DB: {prepare: (sql: string) => f.db.prepare(sql), batch: async (statements: D1PreparedStatement[]) => {
   if ((await channel())!.nonce === old.nonce) await recreate(replacement);
   return f.db.batch(statements);
  }} as unknown as D1Database}};
  await deliverApproval(c, action.approval_id!, inFlight.fetch);
  const current = (await channel())!; expect(current.version).toBe(old.version); expect(current.nonce).not.toBe(old.nonce);
  expect(inFlight.sent).toEqual([]); expect(await links()).toEqual([]); expect(current.last_result).toBeNull();
  const expires = (await f.db.prepare('SELECT expires_at FROM approvals WHERE id=?').bind(action.approval_id).first<number>('expires_at'))!, late = await newLink(agent.c, action.approval_id!, expires, old);
  await expect(f.db.batch(late.statements)).rejects.toThrow('file_commit_conflict'); expect((await call(late.url)).status).toBe(404);
  // A slow result from the old destination must not be shown for the new one.
  await testChannel(f.context(), 'webhook', key(), (async () => {await recreate(replacement); return new Response(null, {status: 500});}) as unknown as typeof fetch); expect((await channel())!.last_result).toBeNull();
  const fresh = recorder(); await deliverApproval(agent.c, action.approval_id!, fresh.fetch);
  expect(fresh.sent.map(sent => sent.url)).toEqual([replacement]); expect(await links()).toHaveLength(1); expect((await call(fresh.sent[0].body.url)).status).toBe(200);
  await decideApproval(f.context(), action.approval_id!, (await reviewApproval(f.context(), action.approval_id!)).digest, 'deny'); await save('webhook', {url: webhook});
 });
 it('shapes Telegram and ntfy messages with a review button and no preview or active agent text', async () => {
  await save('telegram', {bot_token: botToken, chat_id: chat}); await save('ntfy', {topic});
  const path = '/mine/evil.example.com\u202e<b>' + key(), file = await writeFile(f, path), r = {sent: [] as Sent[]};
  await submitDelete(agent.c, path, file.result_revision!, key()); await settle();
  for (const [url, init] of network.mock.calls) r.sent.push({url, init, body: JSON.parse(String(init.body))});
  const telegram = r.sent.find(s => s.url.includes('telegram'))!.body, ntfy = r.sent.find(s => s.url.includes('ntfy'))!.body, shown = visibleText(path);
  expect(telegram).toMatchObject({chat_id: chat, link_preview_options: {is_disabled: true}}); expect(telegram).not.toHaveProperty('parse_mode');
  const [entity] = telegram.entities; expect(telegram.text.slice(entity.offset, entity.offset + entity.length)).toBe(shown); expect(entity.type).toBe('code');
  expect(telegram.text).not.toContain('\u202e'); expect(telegram.reply_markup.inline_keyboard[0][0].url).toMatch(/^https:\/\/locker\.example\.com\/review\//);
  expect(ntfy).toMatchObject({topic, actions: [{action: 'view', label: 'Review', url: ntfy.click}]});
  // Each channel holds its own nonce. Using one closes the request for all.
  expect(new Set(r.sent.map(s => (s.body.url ?? s.body.click ?? s.body.reply_markup.inline_keyboard[0][0].url).split('.').at(-2))).size).toBe(3);
  for (const kind of ['telegram','ntfy']) await removeChannel(f.context(), kind, (await f.db.prepare('SELECT version FROM notification_channels WHERE kind=?').bind(kind).first<number>('version'))!, key());
 });
 it('shows every hidden character that the web diff shows, plus line separators that could fake a line', () => {
  for (let start = 0; start < 0x110000; start += 0x1000) {
   const sample = Array.from({length: 0x1000}, (_, i) => start + i).filter(code => (code < 0xd800 || code > 0xdfff) && code !== 0x2028 && code !== 0x2029).map(code => String.fromCodePoint(code)).join('');
   if (visibleText(sample) !== reveal(sample)) expect(visibleText(sample), start.toString(16)).toBe(reveal(sample));
  }
  expect(visibleText('a\u2028b\u2029c\u{e0041}🙂\n')).toBe('a\\u2028b\\u2029c\\u{e0041}🙂\n');
 });
});

describe('opening a link', () => {
 it('never changes state for GET or HEAD, however often a preview bot fetches any token', async () => {
  const actions = [await ask('delete'), await ask('replace'), await ask('proxy')], before = await (async () => {
   const urls: string[] = [];
   for (const action of actions) {const url = await linkFor(action), page = buttons(await (await call(url)).text()); urls.push(url, page.approve.url, page.deny.url);}
   return {urls, tables: await tables()};
  })();
  for (const url of before.urls) for (const method of ['GET','HEAD','GET']) {
   const response = await call(url, {method, headers: {'user-agent': 'TelegramBot (like TwitterBot)'}});
   expect(response.status).toBe(200); if (method === 'HEAD') expect(await response.text()).toBe('');
  }
  const after = await tables();
  // Showing a request appends to the audit log and the rate counter. Nothing else moves.
  const {audit_events: seen, rate_windows: _a, sqlite_sequence: _s, ...rest} = after, {audit_events: old, rate_windows: _b, sqlite_sequence: _t, ...previous} = before.tables;
  expect(rest).toEqual(previous);
  expect(seen.slice(0, old.length)).toEqual(old); expect(new Set(seen.slice(old.length).map((e: any) => e.operation))).toEqual(new Set(['approval.review']));
  for (const action of actions) expect(await stateOf(action.approval_id!)).toEqual({status: 'pending', state: 'pending'});
 });
 it('serves a script-free page that cannot be framed, cached, indexed or leak its address', async () => {
  const action = await ask('proxy'), response = await call(await linkFor(action)), html = await response.text();
  expect(response.headers.get('content-security-policy')).toMatch(/^default-src 'none'; style-src 'nonce-[^']+'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'$/);
  expect(Object.fromEntries(['cache-control','x-content-type-options','referrer-policy','x-robots-tag'].map(name => [name, response.headers.get(name)])))
   .toEqual({'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-robots-tag': 'noindex, nofollow'});
  expect(html).toContain('<title>Agent Locker</title>'); expect(html).not.toMatch(/<script|<img|<link|http-equiv|og:/i);
  for (const text of ['POST https://api.example.com/v1/send?a=1&amp;b=2','content-type: text/plain','hello',agent.a.name,'approval-task',agent.secret!.name]) expect(html).toContain(text);
  expect(html.includes(CANARY)).toBe(false);
 });
 it('draws the agent’s own pass, and none of it once the link is closed', async () => {
  const action = await ask('proxy'), url = await linkFor(action), html = await (await call(url)).text(), {deny} = buttons(html);
  // The same order as the owner's agent list.
  const order = (await f.db.prepare('SELECT id FROM agents ORDER BY created_at,id').all<{id: string}>()).results.findIndex(item => item.id === agent.a.id);
  for (const page of [html, await (await post(deny.url, deny.digest)).text()]) {expect(page).toContain(keyCut(agent.a.id)); expect(page).toContain(agent.a.name); expect(page).not.toMatch(/ style=/);}
  expect(html).toContain(`--glaze:${glazeFor(order).base};`);
  for (const closed of [await call(url), await post(deny.url, deny.digest)]) {const page = await closed.text(); expect(page).not.toContain(agent.a.name); expect(page).not.toContain(keyCut(agent.a.id));}
 });
 it('escapes markup and exposes hidden characters in agent text', async () => {
  const body = '</pre><script>alert(1)</script>\u202e"\'', headers = {'x-note': '"><b>x</b>'};
  const html = await (await call(await linkFor(await submitProxy(agent.c, requestFor(agent.secret, {body_text: body, headers}), key())))).text();
  expect(html).not.toMatch(/<script|<b>x/); expect(html).toContain('&lt;/pre&gt;&lt;script&gt;'); expect(html).toContain('\\u202e'); expect(html).not.toContain('\u202e');
 });
 it('exposes invisible instructions in new file content and a request body', async () => {
  // Tag characters spell "run" and render as nothing.
  const hidden = '\u{e0072}\u{e0075}\u{e006e}', shown = '\\u{e0072}\\u{e0075}\\u{e006e}';
  const path = `/mine/${key()}\u2028Expires never${hidden}`, file = await writeFile(f, path);
  const replace = await submitWrite(agent.c, path, bytes('\ufeffnotes' + hidden), 'text/plain', file.result_revision!, key()), send = await submitProxy(agent.c, requestFor(agent.secret, {body_text: 'hello' + hidden}), key());
  const [fileUrl, sendUrl] = [await linkFor(replace), await linkFor(send)];
  for (const [url, text] of [[fileUrl, '\\ufeffnotes'], [sendUrl, 'hello']]) {
   const html = await (await call(url)).text(); expect(html).toContain(text + shown); expect(html).not.toMatch(/[\u{e0000}-\u{e007f}\u2028\ufeff]/u);
   const {deny} = buttons(html); expect((await post(deny.url, deny.digest)).status).toBe(200);
  }
  const message = network.mock.calls.map(([, init]) => JSON.parse(String(init.body))).find(body => body.approval_id === replace.approval_id);
  // People read text. Programs match target against real paths, so it stays exact.
  expect(message.text).not.toMatch(/[\u{e0000}-\u{e007f}\u2028]/u); expect(message.target).toBe(path);
 });
 it('says when content is shortened or binary', async () => {
  const long = await (await call(await linkFor(await submitProxy(agent.c, requestFor(agent.secret, {body_text: 'é'.repeat(5000)}), key())))).text();
  expect(long).toContain('Showing 4,000 of 5,000 characters'); expect(long).toContain('é'.repeat(4000) + '</pre>');
  const binary = await (await call(await linkFor(await submitProxy(agent.c, requestFor(agent.secret, {body_text: undefined, body_base64: btoa('\xff\x00')}), key())))).text();
  expect(binary).toContain('Binary content');
 });
});

describe('deciding with a link', () => {
 it('reviews and approves new files in the owner app and by phone link', async ({onTestFinished}) => {
  await f.db.prepare("INSERT INTO approval_rules VALUES('ask-create','file.write','/mine/create/',NULL,1,0)").run();
  onTestFinished(async () => {await f.db.prepare("DELETE FROM approval_rules WHERE id='ask-create'").run();});
  const create = () => submitWrite(agent.c, '/mine/create/' + key(), bytes('first version'), 'text/plain', null, key());
  const web = await create();
  await approve(f, web);
  await sweepActions(f.context());
  expect(await stateOf(web.approval_id!)).toEqual({status: 'succeeded', state: 'approved'});
  const phone = await create(), page = await call(await linkFor(phone));
  expect(page.status).toBe(200);
  const button = buttons(await page.text()).approve;
  expect((await post(button.url, button.digest)).status).toBe(200);
  expect(await stateOf(phone.approval_id!)).toEqual({status: 'succeeded', state: 'approved'});
 });
 it('approves exactly once, runs once, and names the channel in the audit log', async () => {
  const action = await ask('delete'), url = await linkFor(action), page = buttons(await (await call(url)).text());
  const response = await post(page.approve.url, page.approve.digest);
  expect(response.status).toBe(200); expect(await response.text()).toContain('<h1>Approved</h1>');
  expect(await stateOf(action.approval_id!)).toEqual({status: 'succeeded', state: 'approved'});
  expect(await f.db.prepare("SELECT actor_kind,actor_name,decision FROM audit_events WHERE operation='approval.decision' AND approval_id=?").bind(action.approval_id).first())
   .toEqual({actor_kind: 'owner', actor_name: 'Owner (webhook link)', decision: 'approve'});
  for (const again of [page.approve, page.deny]) {
   const replay = await post(again.url, again.digest); expect(replay.status).toBe(409); expect(await replay.text()).toContain('Already approved');
  }
  const opened = await call(url); expect(opened.status).toBe(410); expect(await opened.text()).toContain('Already approved');
  expect(await f.db.prepare('SELECT COUNT(*) AS n FROM execution_attempts WHERE action_id=?').bind(action.id).first('n')).toBe(1);
  expect(await f.db.prepare('SELECT used_action FROM approval_links WHERE approval_id=?').bind(action.approval_id).first('used_action')).toBe('approve');
 });
 it('denies without running anything', async () => {
  const action = await ask('proxy'), page = buttons(await (await call(await linkFor(action))).text()), response = await post(page.deny.url, page.deny.digest);
  expect(await response.text()).toContain('<h1>Denied</h1>'); expect(await stateOf(action.approval_id!)).toEqual({status: 'denied', state: 'denied'});
  expect((await post(page.approve.url, page.approve.digest)).status).toBe(409); expect(await stateOf(action.approval_id!)).toEqual({status: 'denied', state: 'denied'});
 });
 it('lets one of many simultaneous taps win', async () => {
  const action = await ask('delete'), page = buttons(await (await call(await linkFor(action))).text());
  const answers = await Promise.all(Array.from({length: 8}, (_, i) => {const button = i % 2 ? page.deny : page.approve; return post(button.url, button.digest);}));
  expect(answers.filter(r => r.status === 200)).toHaveLength(1); expect(answers.filter(r => r.status === 409)).toHaveLength(7);
  expect(await f.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE operation='approval.decision' AND approval_id=?").bind(action.approval_id).first('n')).toBe(1);
 });
 it('rejects every altered part, and every single-character change, before reading the database', async () => {
  const action = await ask(), other = await ask(), url = await linkFor(action), page = buttons(await (await call(url)).text()), token = page.approve.url.split('/review/')[1];
  const [approval, , expires, nonce, signature] = token.split('.'), foreign = (await linkFor(other)).split('/review/')[1].split('.');
  const forged = [
   [other.approval_id, 'approve', expires, nonce, signature], [approval, 'deny', expires, nonce, signature], [approval, 'approve', String(Number(expires) + 1), nonce, signature],
   [approval, 'approve', expires, foreign[3], signature], [approval, 'approve', expires, nonce, foreign[4]], [approval, 'approve', expires, nonce, ''], [approval, 'approve', expires, nonce],
   [approval, 'APPROVE', expires, nonce, signature], [approval, 'review', expires, nonce, signature],
  ].map(parts => parts.join('.'));
  for (let i = 0; i < token.length; i++) forged.push(token.slice(0, i) + (token[i] === 'a' ? 'b' : 'a') + token.slice(i + 1));
  let touched = 0; const sealed = {...f.env, DB: new Proxy({}, {get() {touched++; throw new Error('database touched');}})} as unknown as typeof f.env;
  for (const value of forged) await expect(readLink(sealed, value), value).rejects.toMatchObject({code: 'invalid_link', status: 404});
  // The whole handler, not just the parser, refuses a forged POST without reading or writing anything.
  for (const value of [...forged.slice(0, 9), 'x', '']) {
   const response = await worker.fetch(new Request(origin + '/review/' + value, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded', origin}, body: 'digest=' + page.approve.digest}), sealed, agent.c.ctx);
   expect(response.status, value).toBe(404);
  }
  expect(touched).toBe(0);
  expect(await stateOf(action.approval_id!)).toEqual({status: 'pending', state: 'pending'});
  // A valid signature from another deployment or key does not verify here.
  const link: Link = {approval, action: 'approve', expires: Number(expires), nonce};
  for (const env of [{...f.env, DEPLOYMENT_ID: 'another-deployment-id'}, {...f.env, LOCKER_ENCRYPTION_KEY: btoa('q'.repeat(32))}]) await expect(readLink(f.env, await signLink(env, link))).rejects.toHaveProperty('code', 'invalid_link');
  // Even the right key cannot mint a link the database never issued.
  const unissued = await signLink(f.env, {...link, nonce: 'A'.repeat(43)});
  expect((await call(origin + '/review/' + unissued)).status).toBe(404); expect((await post(origin + '/review/' + unissued, page.approve.digest)).status).toBe(404);
 });
 it('cannot decide with the review token, another digest, extra fields, another site or another method', async () => {
  const action = await ask(), url = await linkFor(action), {approve} = buttons(await (await call(url)).text()), form = {'content-type': 'application/x-www-form-urlencoded', origin};
  expect((await post(url, approve.digest)).status).toBe(405);
  expect((await post(approve.url, '0'.repeat(64))).status).toBe(409);
  expect((await post(approve.url, approve.digest, {origin: 'https://evil.example.com'})).status).toBe(403);
  expect((await post(approve.url, approve.digest, {origin: 'null'})).status).toBe(403);
  expect((await post(approve.url + '?x=1', approve.digest)).status).toBe(404);
  expect((await call(approve.url, {method: 'POST', headers: form, body: `digest=${approve.digest}&digest=${approve.digest}`})).status).toBe(400);
  expect((await call(approve.url, {method: 'POST', headers: {...form, 'content-type': 'application/json'}, body: '{}'})).status).toBe(400);
  for (const method of ['PUT','PATCH','DELETE','OPTIONS']) expect((await call(approve.url, {method, headers: {origin}})).status).toBe(405);
  expect(await stateOf(action.approval_id!)).toEqual({status: 'pending', state: 'pending'});
  expect((await post(approve.url, approve.digest)).status).toBe(200);
 });
 it('stops at the deadline in both the signature and the database', async () => {
  const action = await ask(), url = await linkFor(action), page = buttons(await (await call(url)).text()), expires = Number(url.split('.').at(-3));
  await expect(readLink(f.env, await signLink(f.env, {approval: action.approval_id!, action: 'approve', expires: Date.now() - 1, nonce: 'A'.repeat(43)}))).rejects.toMatchObject({code: 'link_expired', status: 410});
  vi.useFakeTimers({now: expires, toFake: ['Date']});
  try {for (const response of [await call(url), await post(page.approve.url, page.approve.digest)]) {expect(response.status).toBe(410); expect(await response.text()).toContain('expired');}}
  finally {vi.useRealTimers();}
  // A Worker clock that runs behind must still lose to the database clock.
  const trigger = await f.db.prepare("SELECT sql FROM sqlite_master WHERE name='approval_link_immutable'").first<string>('sql'), late = Date.now() + 40;
  await f.db.batch([f.db.prepare('DROP TRIGGER approval_link_immutable'), f.db.prepare('UPDATE approval_links SET expires_at=? WHERE approval_id=?').bind(late, action.approval_id), f.db.prepare(trigger!)]);
  const token = {approval: action.approval_id!, expires: late, nonce: url.split('.').at(-2)!}, approve = origin + '/review/' + await signLink(f.env, {...token, action: 'approve'});
  vi.useFakeTimers({now: late - 20, toFake: ['Date']});
  try {await new Promise(resolve => setTimeout(resolve, 80)); expect((await post(approve, page.approve.digest)).status).toBe(410);} finally {vi.useRealTimers();}
  expect(await stateOf(action.approval_id!)).toEqual({status: 'pending', state: 'pending'});
 });
 it('dies when the channel is changed, turned off or removed', async () => {
  for (const change of [() => save('webhook', {url: webhook}), () => save('webhook', undefined, false), async () => removeChannel(f.context(), 'webhook', (await readNotifications(f.context())).channels[0].version, key())]) {
   const action = await ask(), url = await linkFor(action), page = buttons(await (await call(url)).text()); await change();
   for (const response of [await call(url), await post(page.approve.url, page.approve.digest)]) {expect(response.status).toBe(410); expect(await response.text()).toContain('turned off');}
   expect(await stateOf(action.approval_id!)).toEqual({status: 'pending', state: 'pending'});
   await expect(f.db.prepare('UPDATE approval_links SET revoked_at=NULL WHERE approval_id=?').bind(action.approval_id).run()).rejects.toThrow('link_closed');
   await save('webhook', {url: webhook});
  }
 });
 it('dies when the owner decides elsewhere, the file changes or the agent is turned off', async () => {
  const decided = await ask(), first = buttons(await (await call(await linkFor(decided))).text());
  await decideApproval(f.context(), decided.approval_id!, first.approve.digest, 'deny');
  expect((await post(first.approve.url, first.approve.digest)).status).toBe(409);
  const path = '/mine/' + key(), file = await writeFile(f, path), stale = await submitDelete(agent.c, path, file.result_revision!, key()), url = await linkFor(stale), second = buttons(await (await call(url)).text());
  await submitWrite(f.context(), path, bytes('changed'), 'text/plain', file.result_revision!, key());
  const opened = await call(url); expect(opened.status).toBe(409); expect(await opened.text()).toContain('no longer valid');
  expect(await stateOf(stale.approval_id!)).toEqual({status: 'pending', state: 'pending'});
  expect((await post(second.approve.url, second.approve.digest)).status).toBe(409); expect(await stateOf(stale.approval_id!)).toEqual({status: 'invalidated', state: 'invalidated'});
  const off = await ask(), third = buttons(await (await call(await linkFor(off))).text()); await setAgentStatus(f.context(), agent.a.id, 'disabled');
  expect((await post(third.approve.url, third.approve.digest)).status).toBe(409); expect(await stateOf(off.approval_id!)).toEqual({status: 'invalidated', state: 'invalidated'});
  await setAgentStatus(f.context(), agent.a.id, 'enabled');
 });
 it('rolls back the decision when its audit entry cannot be written', async () => {
  const action = await ask(), page = buttons(await (await call(await linkFor(action))).text());
  await f.db.prepare("CREATE TRIGGER refuse_audit BEFORE INSERT ON audit_events WHEN NEW.operation='approval.decision' BEGIN SELECT RAISE(ABORT,'down'); END").run();
  try {expect((await post(page.approve.url, page.approve.digest)).status).toBe(503);} finally {await f.db.prepare('DROP TRIGGER refuse_audit').run();}
  expect(await stateOf(action.approval_id!)).toEqual({status: 'pending', state: 'pending'});
  expect(await f.db.prepare('SELECT used_at FROM approval_links WHERE approval_id=?').bind(action.approval_id).first('used_at')).toBeNull();
  expect((await post(page.approve.url, page.approve.digest)).status).toBe(200);
 });
 it('limits tries, pauses in maintenance, and clears old link rows', async () => {
  const action = await ask(), url = await linkFor(action), page = buttons(await (await call(url)).text());
  for (let i = 0; i < 10; i++) expect((await post(page.approve.url, '0'.repeat(64))).status).toBe(409);
  expect((await post(page.approve.url, page.approve.digest)).status).toBe(429);
  await f.db.prepare('UPDATE settings SET maintenance=1').run();
  try {const paused = await call(url); expect(paused.status).toBe(503); expect(await paused.text()).toContain('paused');} finally {await f.db.prepare('UPDATE settings SET maintenance=0').run();}
  await f.db.prepare("INSERT INTO approval_links(nonce_hash,approval_id,channel,created_at,expires_at) VALUES(?,?,'webhook',0,1)").bind('f'.repeat(64), action.approval_id).run();
  await sweepActions(f.context());
  expect(await f.db.prepare('SELECT COUNT(*) AS n FROM approval_links WHERE expires_at=1').first('n')).toBe(0);
  expect(await f.db.prepare('SELECT COUNT(*) AS n FROM approval_links WHERE approval_id=?').bind(action.approval_id).first('n')).toBe(1);
 });
});
