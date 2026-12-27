import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAction, sweepActions, waitForAction } from '../src/approvals';
import { rate } from '../src/auth';
import { submitDelete, submitWrite } from '../src/file-actions';
import { cleanupFiles } from '../src/file-cleanup';
import { listFiles } from '../src/files';
import { handleRequest } from '../src/index';
import { indexStatements } from '../src/search-index';
import { bytes } from '../src/security';
import type { Env } from '../src/types';
import { key, setupAgent } from './approval-helpers';
import { database } from './helpers';

// Each D1 call is a network round trip on Cloudflare, and calls made one after
// another add up. These budgets fail when a change puts a call back.
let f: Awaited<ReturnType<typeof database>>, user: Awaited<ReturnType<typeof setupAgent>>;
let calls: string[] = [], background: Promise<unknown>[] = [];
beforeAll(async () => {f = await database(); user = await setupAgent(f, false);});
afterAll(async () => {await f?.runtime.dispose();});

function counted(): Env {
 const wrap = (raw: D1PreparedStatement, sql: string): any => ({raw, bind: (...args: unknown[]) => wrap(raw.bind(...args), sql),
  ...Object.fromEntries((['first', 'all', 'run'] as const).map(name => [name, (...args: []) => {calls.push(sql); return raw[name](...args);}]))});
 return {...f.env, DB: {prepare: (sql: string) => wrap(f.db.prepare(sql), sql),
  batch: (items: {raw: D1PreparedStatement}[]) => {calls.push(`batch of ${items.length}`); return f.db.batch(items.map(item => item.raw));}} as unknown as D1Database};
}
async function send(route: string, owner = false, method = 'GET', body?: string, headers: Record<string, string> = {}) {
 calls = []; background = [];
 const response = await handleRequest(new Request(`${f.env.PUBLIC_ORIGIN}/api/v1/${owner ? 'owner/' : ''}${route}`, {method, body, headers: {
  authorization: 'Bearer ' + (owner ? f.env.OWNER_TOKEN : user.t.token), 'idempotency-key': key(), 'content-type': 'application/json', ...headers}}),
 counted(), {waitUntil: (work: Promise<unknown>) => {background.push(work);}} as unknown as ExecutionContext);
 expect(response.status).toBeLessThan(300);
 return response;
}
const write = (path: string, text = 'text') => submitWrite(f.context(), path, bytes(text), 'text/plain', null, key());
const events = async (operation: string) => (await f.db.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE operation=?').bind(operation).first<number>('n'))!;
async function ask(path: string) {
 const file = await write(path);
 await f.db.prepare("INSERT OR IGNORE INTO approval_rules VALUES('ask','file.delete','/mine/ask/',NULL,1,0)").run();
 return submitDelete(user.c, path, file.result_revision!, key());
}

describe('D1 round trips', () => {
 it('stays within budget for agent reads, lists, searches and writes', async () => {
  await write('/mine/budget');
  await send('files/content?path=/mine/budget'); expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(8);
  await send('files?prefix=/mine/'); expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(8);
  await send('files/search?q=budget'); expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(8);
  await send('files/content?path=/mine/budget-write', false, 'PUT', 'text', {'if-none-match': '*', 'content-type': 'text/plain'});
  expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(13);
 });

 it('stays within budget from review to execution, and for the overview poll', async () => {
  const action = await ask('/mine/ask/budget');
  const review = await (await send('approvals/' + action.approval_id, true)).json<any>(); expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(7);
  await send(`approvals/${action.approval_id}/decision`, true, 'POST', JSON.stringify({digest: review.digest, decision: 'approve'}));
  await Promise.all(background);
  expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(14);
  expect((await getAction(user.c, action.id)).status).toBe('succeeded');
  await send('overview?cursor=0', true); expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(3);
 });

 it('waits with one read per poll and one audit entry, then rechecks access', async () => {
  const action = await ask('/mine/ask/wait'), before = await events('action.get');
  const c = {...user.c, env: counted()}; calls = [];
  expect(await waitForAction(c, action, 2)).toMatchObject({id: action.id, status: 'pending'});
  expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(8);
  expect(await events('action.get')).toBe(before + 1);
  const waiting = waitForAction(user.c, action, 5);
  await f.db.prepare("UPDATE access_rules SET expires_at=1 WHERE resource='/mine/'").run();
  await expect(waiting).rejects.toMatchObject({code: 'access_denied', status: 403});
  await f.db.prepare("UPDATE access_rules SET expires_at=NULL WHERE resource='/mine/'").run();
 });
});

describe('bounded work', () => {
 it('lists exactly one folder at its byte boundaries', async () => {
  for (const path of ['/edge/a', '/edge/\u{10ffff}', '/edge/sub/b', '/edge.md', '/edge0', '/edge-1', '/Edge/a']) await write(path);
  const listed = async (prefix: string) => (await listFiles(f.context(), prefix, 100)).files.map(file => file.path);
  expect(await listed('/edge/')).toEqual(['/edge/a', '/edge/sub/b', '/edge/\u{10ffff}']);
  expect(await listed('/')).toEqual(expect.arrayContaining(['/edge0', '/edge-1', '/edge.md', '/Edge/a']));
  const first = await listFiles(f.context(), '/edge/', 1);
  expect((await listFiles(f.context(), '/edge/', 100, first.cursor!)).files.map(file => file.path)).toEqual(['/edge/sub/b', '/edge/\u{10ffff}']);
 });

 it('adds a file without reading the rest of the search index', async () => {
  for (let i = 0; i < 30; i++) await write('/indexed/' + i, 'words');
  const [remove] = indexStatements(f.context(), '/indexed/new', 'revision', []);
  expect((await remove.run()).meta.rows_read).toBeLessThan(10);
  expect(await f.db.prepare("SELECT COUNT(*) AS n FROM file_fts WHERE file_fts MATCH 'words'").first('n')).toBe(30);
 });

 it('stops counting at the first limit that is exceeded', async () => {
  const limits = [['token:busy', 'file', 2], ['agent:shared', 'file', 100]] as [string, string, number][];
  for (let i = 0; i < 2; i++) await rate(f.context(), ...limits);
  for (let i = 0; i < 3; i++) await expect(rate(f.context(), ...limits)).rejects.toMatchObject({code: 'rate_limited', status: 429});
  expect(await f.db.prepare("SELECT SUM(count) AS n FROM rate_windows WHERE identity='agent:shared'").first('n')).toBe(2);
 });

 it('removes old rate counters and leaves healthy requests alone in the sweep', async () => {
  const waiting = await ask('/mine/ask/healthy'), late = await ask('/mine/ask/revoked');
  await f.db.prepare("INSERT INTO rate_windows VALUES('token:old','file',1,1,1)").run();
  await f.db.prepare("INSERT INTO access_rules(id,agent_id,resource,effect,version,created_at) VALUES('block',?,'/mine/ask/revoked','deny',1,0)").bind(user.a.id).run();
  await sweepActions(f.context());
  const status = (id: string) => f.db.prepare('SELECT status FROM actions WHERE id=?').bind(id).first('status');
  expect(await status(waiting.id)).toBe('pending'); expect(await status(late.id)).toBe('invalidated');
  expect(await f.db.prepare("SELECT COUNT(*) AS n FROM rate_windows WHERE identity='token:old'").first('n')).toBe(0);
 });

 it('keeps the storage totals equal to the revisions they count', async () => {
  const totals = async () => {
   const [counter, actual] = await f.db.batch([f.db.prepare('SELECT bytes,staged_bytes FROM storage_usage'), f.db.prepare(`SELECT SUM(length) AS bytes,
    SUM(CASE WHEN published_at IS NULL THEN length ELSE 0 END) AS staged_bytes FROM file_revisions`)]);
   expect(counter.results).toEqual(actual.results); return counter.results[0] as {bytes: number; staged_bytes: number};
  };
  const start = await totals(), first = await write('/usage', '12345'); expect(await totals()).toEqual({...start, bytes: start.bytes + 5});
  await f.db.prepare("INSERT OR IGNORE INTO approval_rules VALUES('usage','file.write','/mine/staged/',NULL,1,0)").run();
  await submitWrite(user.c, '/mine/staged/a', bytes('123'), 'text/plain', null, key());
  expect(await totals()).toEqual({bytes: start.bytes + 8, staged_bytes: start.staged_bytes + 3});
  await submitDelete(f.context(), '/usage', first.result_revision!, key());
  await f.db.prepare('UPDATE actions SET result_expires_at=1').run(); await f.db.prepare('UPDATE file_revisions SET retain_until=1 WHERE id=?').bind(first.result_revision).run();
  await cleanupFiles(f.context()); expect((await totals()).bytes).toBe(start.bytes + 3);
  await f.db.prepare('UPDATE settings SET quota_bytes=?').bind(start.bytes + 3).run();
  await expect(write('/over', '1')).rejects.toMatchObject({code: 'quota_exceeded', status: 429}); await totals();
 });
});
