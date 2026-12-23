import { readFile, readdir } from 'node:fs/promises';
import { posix } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accessPredicate, decide, decisionStatement, listPredicate, unpackAccess, verdict, visibleGrants, type Resource } from '../src/access';
import { listFiles } from '../src/files';
import { path } from '../src/security';
import { NOW } from '../src/types';
import { mulberry32, permissions, referenceDecide, referencePermission, seed, type Rule, type World } from './access-reference';
import { database } from './helpers';

const alphabet = ['a', 'a_b', 'aXb', 'A', 'proj', 'projects', 'café', '🙂', 'x.md', 'b'];
const pick = <T>(random: () => number, items: readonly T[]) => items[Math.floor(random() * items.length)];
const hour = 3600000;
// Valid names that break wildcard, case-folding, normalizing or UTF-16 comparisons.
const hostile = ['a', 'ab', 'a_b', 'aXb', 'a*', '[a]', 'A', 'proj', 'projects', 'é', 'É', 'ß', 'SS', 'ı', 'I', 'ﬁ', 'fi', '\u0430', 'a\u200b', '…', '...', ' a', 'a ',
 "o'b", '"q"', '\uE000', '🙂', '👩\u200d💻', '日本', '-', '~'];

function generate(random: () => number) {
 const now = Date.now();
 const files = new Set(['/a', '/a/b/x.md', '/aXb/c', '/projects/a.md', '/🙂/x.md']);
 while (files.size < 12) {
  const segments = Array.from({length: 1 + Math.floor(random() * 3)}, () => pick(random, alphabet));
  files.add('/' + segments.join('/'));
 }
 const folders = new Set(['/']);
 for (const file of files) {
  for (let i = file.indexOf('/', 1); i > 0; i = file.indexOf('/', i + 1)) folders.add(file.slice(0, i + 1));
 }
 const resources = [...files, ...folders, '/proj/', '/a_b/', '/A/', '/proj'];
 const agents: World['agents'] = ['A', 'B', 'C'].map(id => ({id, status: random() < 0.2 ? 'disabled' : 'enabled'}));
 const tokens = agents.map(({id}) => ({
  id: 't' + id, agentId: id, revoked: random() < 0.1, expiresAt: now + (random() < 0.1 ? -hour : hour),
 }));
 const rules: Rule[] = [];
 const count = Math.floor(random() * 15);
 while (rules.length < count) {
  const agentId = random() < 0.15 ? null : pick(random, agents).id;
  const resource = pick(random, resources);
  if (rules.some(r => r.agentId === agentId && r.resource === resource)) continue;
  if (agentId === null || random() < 0.25) {
   rules.push({agentId, resource, effect: 'deny'});
  } else {
   const bits = 1 + Math.floor(random() * 7);
   rules.push({agentId, resource, effect: 'allow', read: !!(bits & 1), write: !!(bits & 2), delete: !!(bits & 4),
    expiresAt: pick(random, [null, now - hour, now + hour])});
  }
 }
 return {now, agents, tokens, rules, files: [...files], folders: [...folders]};
}

// Miniflare crosses the process boundary for prepare and bind, even with db.batch.
// Reuse statements for identical inputs. D1 still evaluates each one against the current world.
function reuseStatements<Args extends (string | boolean)[]>(prepare: (...args: Args) => D1PreparedStatement) {
 const statements = new Map<string, D1PreparedStatement>();
 return (...args: Args) => {
  const key = JSON.stringify(args);
  let statement = statements.get(key);
  if (!statement) {
   statement = prepare(...args);
   statements.set(key, statement);
  }
  return statement;
 };
}

describe('D1 access model', () => {
 let f: Awaited<ReturnType<typeof database>>;
 beforeAll(async () => { f = await database(); });
 afterAll(async () => { await f?.runtime.dispose(); });
 const context = (id: string) => f.context({kind: 'agent', agentId: id, tokenId: 't' + id, name: id});

 const sql = reuseStatements((s: string) => f.db.prepare(s));
 function load(w: World & {files: string[]}) {
  return [
   ...['actions', 'access_rules', 'agent_tokens', 'agents', 'file_revisions', 'files'].map(table => sql('DELETE FROM ' + table)),
   ...w.agents.map(a => sql('INSERT INTO agents(id,name,status,created_at) VALUES(?,?,?,0)').bind(a.id, a.id, a.status)),
   ...w.tokens.map(t => sql(`INSERT INTO agent_tokens(id,agent_id,token_hash,prefix,label,created_at,expires_at,revoked_at)
    VALUES(?,?,lower(hex(randomblob(32))),'fixture','test',?,?,?)`).bind(t.id, t.agentId, w.now - 2 * hour, t.expiresAt, t.revoked ? w.now : null)),
   ...w.rules.map((r, i) => sql(`INSERT INTO access_rules(id,agent_id,resource,effect,read,write,"delete",expires_at,version,created_at)
    VALUES(?,?,?,?,?,?,?,?,1,0)`).bind(String(i), r.agentId, r.resource, r.effect,
    +(r.effect === 'allow' && r.read), +(r.effect === 'allow' && r.write), +(r.effect === 'allow' && r.delete), r.effect === 'allow' ? r.expiresAt : null)),
   sql('INSERT INTO files(id,path,created_at,modified_at) SELECT key,value,0,0 FROM json_each(?)').bind(JSON.stringify(w.files)),
   sql(`INSERT INTO actions(id,agent_id,token_id,request_id,operation,target,digest,submission_digest,config_version,status,created_at,updated_at,expires_at)
    SELECT t.id || ':' || f.id,t.agent_id,t.id,'test','file.write',f.path,'','',1,'succeeded',0,0,1 FROM agent_tokens t CROSS JOIN files f`),
  ];
 }

 it(`agrees with the reference for 200 worlds, including list and commit SQL (ACCESS_SEED=${seed})`, async () => {
  const random = mulberry32(seed);
  const seen = new Set<string>();
  const point = reuseStatements((agentId: string, target: string, list: boolean) =>
   decisionStatement(context(agentId), target, list));
  const list = f.db.prepare(`WITH q(agent) AS (SELECT id FROM agents)
   SELECT q.agent, p.value AS prefix, f.path FROM q CROSS JOIN json_each(?) p CROSS JOIN files f
   WHERE substr(f.path,1,length(p.value))=p.value AND ${accessPredicate('read','q.agent','f.path')}`);
  // The set form gates files.list actions and list review rules. Identity hides blocked allows.
  const listable = f.db.prepare(`WITH q(agent) AS (SELECT id FROM agents)
   SELECT q.agent, p.prefix FROM q CROSS JOIN (SELECT value AS prefix FROM json_each(?)) p WHERE ${listPredicate('q.agent','p.prefix')}`);
  const guard = f.db.prepare(`SELECT a.agent_id, a.target,
   ${permissions.map(perm => `${accessPredicate(perm, 'a.agent_id', 'a.target')} AS "${perm}"`).join(', ')}
   FROM actions a`);
  for (let i = 0; i < 200; i++) {
   const w = generate(random);
   const setup = load(w);
   const cases = w.tokens.flatMap(t => [
    ...[...w.files, ...w.folders].map(target => ({t, target, list: false})),
    ...w.folders.map(target => ({t, target, list: true})),
   ]);
   // Batch exactly the production point queries to avoid one IPC round trip per path.
   const rows = await f.db.batch<Record<string, string | number>>([
    ...setup, ...cases.map(({t, target, list}) => point(t.agentId, target, list)),
    listable.bind(JSON.stringify(w.folders)), list.bind(JSON.stringify(w.folders)), guard,
   ]);
   for (const [j, {t, target, list}] of cases.entries()) {
    const access = unpackAccess(rows[setup.length + j].results[0] as Record<string, number>);
    for (const perm of list ? ['read'] as const : permissions) {
     const answer = verdict(access, perm);
     const actual = answer.ok ? 'allow' : answer.deniedBy;
     seen.add(actual);
     const expected = referenceDecide(w, t.agentId, t.id, target, perm, list);
     if (actual !== expected) expect(actual, `world ${i}, ${t.agentId} ${list ? 'list' : perm} ${target}`).toBe(expected);
    }
   }
   const visible = new Set<string>();
   for (const {id} of w.agents) for (const prefix of w.folders) for (const file of w.files) {
    if (file.startsWith(prefix) && referencePermission(w, id, file, 'read') === 'allow') visible.add(`${id} ${prefix} ${file}`);
   }
   expect(new Set(rows.at(-2)!.results.map(r => `${r.agent} ${r.prefix} ${r.path}`)), `list, world ${i}`).toEqual(visible);
   const listed = new Set<string>();
   for (const {id} of w.agents) for (const prefix of w.folders) {
    if (referencePermission(w, id, prefix, 'read', true) === 'allow') listed.add(`${id} ${prefix}`);
   }
   expect(new Set(rows.at(-3)!.results.map(r => `${r.agent} ${r.prefix}`)), `list predicate, world ${i}`).toEqual(listed);
   for (const {id} of w.agents) {
    const shown = (await visibleGrants(context(id))).map(g => g.resource).sort();
    const expected = w.rules.filter(r => r.effect === 'allow' && r.agentId === id && (r.expiresAt === null || r.expiresAt > w.now)
     && !w.rules.some(d => d.effect === 'deny' && (d.agentId === null || d.agentId === id)
      && (d.resource.endsWith('/') ? r.resource.startsWith(d.resource) : d.resource === r.resource)))
     .map(r => r.resource).sort();
    expect(shown, `identity, world ${i}, ${id}`).toEqual(expected);
   }
   const actions = rows.at(-1)!.results;
   expect(actions).toHaveLength(w.files.length * w.agents.length);
   for (const a of actions) for (const perm of permissions) {
    const allowed = referencePermission(w, String(a.agent_id), String(a.target), perm) === 'allow';
    if (a[perm] !== +allowed) expect(a[perm], `guard, world ${i}, ${a.agent_id} ${perm} ${a.target}`).toBe(+allowed);
   }
  }
  expect(seen).toEqual(new Set(['allow', 'blocked', 'locked', 'no_grant', 'agent_disabled', 'credential_revoked']));
 }, 120_000);

 it(`agrees with the reference for 3,000 more rule trees, before and after switches change (ACCESS_SEED=${seed})`, async () => {
  const random = mulberry32(seed ^ 0x9e3779b9), chance = (p: number) => random() < p;
  const seen = new Set<string>();
  let decisions = 0;
  const listable = f.db.prepare(`WITH q(agent) AS (SELECT id FROM agents)
   SELECT q.agent,p.prefix FROM q CROSS JOIN (SELECT value AS prefix FROM json_each(?)) p WHERE ${listPredicate('q.agent','p.prefix')}`);
  const matrix = f.db.prepare(`WITH q(agent) AS (SELECT id FROM agents) SELECT q.agent,f.path,
   ${permissions.map(perm => `${accessPredicate(perm, 'q.agent', 'f.path')} AS "${perm}"`).join(', ')} FROM q CROSS JOIN files f`);
  const insertRules = (rules: Rule[], from: number) => f.db.prepare(`INSERT INTO access_rules(id,agent_id,resource,effect,read,write,"delete",expires_at,version,created_at)
   SELECT value->>7,value->>0,value->>1,value->>2,value->>3,value->>4,value->>5,value->>6,1,0 FROM json_each(?)`).bind(JSON.stringify(rules.map((r, i) => [...
   r.effect === 'deny' ? [r.agentId, r.resource, 'deny', 0, 0, 0, null] : [r.agentId, r.resource, 'allow', +r.read, +r.write, +r.delete, r.expiresAt], 'r' + (from + i)])));
  for (let forest = 0; forest < 10; forest++) {
   const files = new Set<string>();
   while (files.size < 16) {
    const segments = Array.from({length: 1 + Math.floor(random() * 4)}, () => pick(random, hostile));
    files.add('/' + segments.join('/'));
    // A neighbour that differs by one trailing character, by case or by a wildcard match.
    segments[segments.length - 1] += pick(random, ['', 's', '_', '*', ' ', '\u200b']); files.add('/' + segments.join('/'));
   }
   const folders = new Set(['/']);
   for (const file of files) for (let i = file.indexOf('/', 1); i > 0; i = file.indexOf('/', i + 1)) folders.add(file.slice(0, i + 1));
   const resources = [...files, ...folders, ...[...files].map(file => file + '/')];
   for (const resource of resources) expect(path(resource, resource.endsWith('/'))).toBe(resource);
   const now = Date.now();
   const agents: World['agents'] = Array.from({length: 300}, (_, i) => ({id: 'a' + i, status: chance(0.1) ? 'disabled' : 'enabled'}));
   const tokens = agents.map(({id}) => ({id: 't' + id, agentId: id, revoked: chance(0.05), expiresAt: now + (chance(0.05) ? -hour : hour)}));
   const tree = (agentId: string | null, count: number): Rule[] => {
    const chosen = new Map<string, Rule>();
    for (let i = 0; i < count; i++) {
     const resource = pick(random, resources), bits = 1 + Math.floor(random() * 7);
     chosen.set(resource, agentId === null || chance(0.25) ? {agentId, resource, effect: 'deny'}
      : {agentId, resource, effect: 'allow', read: !!(bits & 1), write: !!(bits & 2), delete: !!(bits & 4), expiresAt: pick(random, [null, null, now - hour, now + hour])});
    }
    return [...chosen.values()];
   };
   // A lock on a whole branch would hide the other outcomes, so most forests lock only a little.
   const w: World = {now, agents, tokens, rules: [...tree(null, forest % 3), ...agents.flatMap(a => tree(a.id, Math.floor(random() * 9)))]};
   const check = async (setup: D1PreparedStatement[], round: string) => {
    const points = agents.map(a => {const list = chance(0.3); return {a, list, target: pick(random, list ? [...folders] : resources)};});
    const rows = await f.db.batch<Record<string, string | number>>([...setup, matrix, listable.bind(JSON.stringify([...folders])),
     ...points.map(({a, list, target}) => decisionStatement(context(a.id), target, list))]);
    const byAgent = new Map<string | null, Rule[]>();
    for (const rule of w.rules) byAgent.set(rule.agentId, [...byAgent.get(rule.agentId) ?? [], rule]);
    const own = new Map(agents.map(a => [a.id, {...w, rules: [...byAgent.get(null) ?? [], ...byAgent.get(a.id) ?? []]}]));
    const table = rows[setup.length].results; expect(table).toHaveLength(agents.length * files.size);
    for (const row of table) for (const perm of permissions) {
     decisions++; const allowed = +(referencePermission(own.get(String(row.agent))!, String(row.agent), String(row.path), perm) === 'allow');
     if (row[perm] !== allowed) expect(row[perm], `forest ${forest} ${round}, ${row.agent} ${perm} ${JSON.stringify(row.path)}`).toBe(allowed);
    }
    const listed = new Set(rows[setup.length + 1].results.map(r => `${r.agent} ${r.prefix}`));
    for (const {id} of agents) for (const prefix of folders) {
     decisions++; const allowed = referencePermission(own.get(id)!, id, prefix, 'read', true) === 'allow';
     if (listed.has(`${id} ${prefix}`) !== allowed) expect(!allowed, `forest ${forest} ${round}, ${id} list ${JSON.stringify(prefix)}`).toBe(allowed);
    }
    for (const [i, {a, list, target}] of points.entries()) {
     const access = unpackAccess(rows[setup.length + 2 + i].results[0] as Record<string, number>);
     for (const perm of list ? ['read'] as const : permissions) {
      decisions++; const answer = verdict(access, perm), actual = answer.ok ? 'allow' : answer.deniedBy; seen.add(actual);
      const expected = referenceDecide(own.get(a.id)!, a.id, 't' + a.id, target, perm, list);
      if (actual !== expected) expect(actual, `forest ${forest} ${round}, ${a.id} ${list ? 'list' : perm} ${JSON.stringify(target)}`).toBe(expected);
     }
    }
   };
   await check([...['actions', 'access_rules', 'agent_tokens', 'agents', 'file_revisions', 'files'].map(table => sql('DELETE FROM ' + table)),
    f.db.prepare(`INSERT INTO agents(id,name,status,created_at) SELECT value->>'id',value->>'id',value->>'status',0 FROM json_each(?)`).bind(JSON.stringify(agents)),
    f.db.prepare(`INSERT INTO agent_tokens(id,agent_id,token_hash,prefix,label,created_at,expires_at,revoked_at)
     SELECT value->>'id',value->>'agentId',lower(hex(randomblob(32))),'fixture','test',?,value->>'expiresAt',CASE WHEN value->>'revoked' THEN ? END FROM json_each(?)`).bind(now - 2 * hour, now, JSON.stringify(tokens)),
    insertRules(w.rules, 0), f.db.prepare('INSERT INTO files(id,path,created_at,modified_at) SELECT key,value,0,0 FROM json_each(?)').bind(JSON.stringify([...files]))], 'first');
   // The next decision must already see every switch. Nothing is reloaded or cleared in between.
   const flipped = agents.filter(() => chance(0.2)), stopped = tokens.filter(t => !t.revoked && chance(0.1)), kept = w.rules.filter(() => !chance(0.3));
   for (const a of flipped) a.status = a.status === 'enabled' ? 'disabled' : 'enabled';
   for (const t of stopped) t.revoked = true;
   const lock = pick(random, resources), added: Rule[] = kept.some(r => r.agentId === null && r.resource === lock) ? [] : [{agentId: null, resource: lock, effect: 'deny'}];
   const removed = w.rules.map((r, i) => kept.includes(r) ? -1 : i).filter(i => i >= 0), size = w.rules.length;
   w.rules = [...kept, ...added];
   expect([flipped, stopped, removed].every(changes => changes.length > 0)).toBe(true);
   await check([
    f.db.prepare(`UPDATE agents SET status=CASE status WHEN 'enabled' THEN 'disabled' ELSE 'enabled' END WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(flipped.map(a => a.id))),
    f.db.prepare('UPDATE agent_tokens SET revoked_at=? WHERE id IN (SELECT value FROM json_each(?))').bind(now, JSON.stringify(stopped.map(t => t.id))),
    f.db.prepare(`DELETE FROM access_rules WHERE id IN (SELECT 'r'||value FROM json_each(?))`).bind(JSON.stringify(removed)), insertRules(added, size)], 'after switches');
  }
  console.info(`3,000 rule trees, ${decisions.toLocaleString('en-US')} decisions compared`);
  expect(seen).toEqual(new Set(['allow', 'blocked', 'locked', 'no_grant', 'agent_disabled', 'credential_revoked']));
 }, 120_000);

 const allow = (resource: string, perm: 'read' | 'write' = 'read'): Rule => ({
  agentId: 'A', resource, effect: 'allow', read: perm === 'read', write: perm === 'write', delete: false, expiresAt: null,
 });
 const deny = (resource: string, agentId: string | null = 'A'): Rule => ({resource, agentId, effect: 'deny'});
 async function seedRules(rules: Rule[], files: string[] = []) {
  const now = Date.now();
  await f.db.batch(load({now, files, rules, agents: [{id:'A', status:'enabled'}],
   tokens: [{id:'tA', agentId:'A', revoked:false, expiresAt:now + hour}]}));
 }
 async function answer(target: Resource, perm: 'read' | 'write' = 'read') {
  const v = verdict(await decide(context('A'), target), perm);
  return v.ok ? 'allow' : v.deniedBy;
 }

 it('distinguishes exact files, literal prefixes and folder boundaries', async () => {
  await seedRules([allow('/proj'), allow('/proj/', 'write'), allow('/a_b/'), allow('/A/'), allow('/🙂/'), allow('/a'), allow('/a/', 'write')]);
  expect(await answer('/proj')).toBe('allow');
  for (const p of ['/proj/a.md', '/projects', '/projects/a.md', '/aXb/c', '/a/x', '/🙂x/c'] as const) expect(await answer(p)).toBe('no_grant');
  expect(await answer('/proj/a.md', 'write')).toBe('allow');
  expect(await answer('/projects/a.md', 'write')).toBe('no_grant');
  expect(await answer('/🙂/x')).toBe('allow');
  expect(await answer('/a')).toBe('allow');
  expect(await answer('/a/x', 'write')).toBe('allow');
  expect(await answer('/a', 'write')).toBe('no_grant');
 });

 it('sums independent allows, then applies denies and locks regardless of specificity', async () => {
  await seedRules([allow('/a/'), allow('/a/b/', 'write'), deny('/a/b/private'), deny('/c/'), allow('/c/public')]);
  expect(await answer('/a/b/x')).toBe('allow');
  expect(await answer('/a/b/x', 'write')).toBe('allow');
  expect(await answer('/a/b/private', 'write')).toBe('blocked');
  expect(await answer('/c/public')).toBe('blocked');
  await seedRules([deny('/'), allow('/c/public'), deny('/c/public', null)]);
  expect(await answer('/a')).toBe('blocked');
  expect(await answer('/c/public')).toBe('locked');
  await seedRules([allow('/'), deny('/', null)]);
  expect(await answer('/')).toBe('locked');
  expect(await answer('/a/b/c')).toBe('locked');
 });

 async function publishFiles() {
  await f.db.batch([
   f.db.prepare(`INSERT INTO file_revisions(id,file_id,object_key,hash,length,media_type,author_kind,uploaded,created_at,published_at)
    SELECT id,id,id,'',0,'text/plain','owner',1,0,0 FROM files`),
   f.db.prepare('UPDATE files SET current_revision_id=id'),
  ]);
 }

 it('uses SQLite binary pagination order, including astral and BMP private-use characters', async () => {
  const order = ['/a', '/a/b', '/é', '/\uE000', '/🙂', '/🙂/a'];
  await seedRules([allow('/')], [...order].reverse());
  await publishFiles();
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
   const page = await listFiles(context('A'), '/', 2, cursor);
   seen.push(...page.files.map(r => r.path));
   cursor = page.cursor ?? undefined;
  } while (cursor && seen.length <= order.length);
  expect(seen).toEqual(order);
  expect(cursor).toBeUndefined();
 });

 it('keeps point checks under 20 ms with 1,000 rules and fills a 100-file page', async () => {
  const files = Array.from({length: 150}, (_, i) => '/proj/' + String(i).padStart(3, '0'));
  await seedRules([], files);
  await f.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<999)
   INSERT INTO access_rules(id,agent_id,resource,effect,read,version,created_at)
   SELECT i,'A',CASE WHEN i=999 THEN '/proj/' ELSE '/else/' || i END,'allow',1,1,0 FROM n`).run();
  await publishFiles();
  const samples: number[] = [];
  for (let i = 0; i < 20; i++) {
   const start = performance.now();
   const result = await answer('/proj/001');
   samples.push(performance.now() - start);
   expect(result).toBe('allow');
  }
  // A percentile keeps a single GC pause from changing the result.
  const p95 = samples.sort((a, b) => a - b)[18];
  console.info(`1,000 rules, 20 D1 checks: p95 ${p95.toFixed(2)} ms`);
  expect(p95).toBeLessThan(20);
  const page = await listFiles(context('A'), '/', 100);
  expect(page.files).toHaveLength(100);
  expect(page.cursor).toBeTruthy();
 });

 it('expires exactly at the database clock, down to a millisecond', async () => {
  await seedRules([allow('/before'), allow('/equal'), allow('/after')]);
  // SQLite freezes 'now' within one step. The view pins expiry to that same instant,
  // avoiding sleeps and keeping the real clock expression in the production query.
  await f.db.batch([
   f.db.prepare('ALTER TABLE access_rules RENAME TO clock_rules'),
   f.db.prepare(`CREATE VIEW access_rules AS SELECT id,agent_id,resource,effect,read,write,"delete",
    ${NOW} + CASE resource WHEN '/before' THEN 1 WHEN '/equal' THEN 0 ELSE -1 END AS expires_at FROM clock_rules`),
  ]);
  try {
   expect(await answer('/before')).toBe('allow');
   expect(await answer('/equal')).toBe('no_grant');
   expect(await answer('/after')).toBe('no_grant');
  } finally {
   await f.db.batch([f.db.prepare('DROP VIEW access_rules'), f.db.prepare('ALTER TABLE clock_rules RENAME TO access_rules')]);
  }
 });
});

it('rejects NFC aliases, controls, retained escapes and overlong UTF-8 paths', () => {
 for (const p of ['/cafe\u0301', '/\u037e', '/a//b', '/a/../b', 'a', '/a/.', '/x%2fy', '/%252e%252e', '/a\0b', '/a\u0085', '/a/']) {
  expect(() => path(p)).toThrowError('invalid path');
 }
 const segment = 'é'.repeat(127) + 'a';
 const full = ('/' + segment).repeat(3) + '/z/' + 'x'.repeat(253);
 expect(Buffer.byteLength(full)).toBe(1024);
 expect(path(full)).toBe(full);
 expect(() => path(full + 'x')).toThrowError('invalid path');
 expect(() => path('/' + segment + 'x')).toThrowError('invalid path');
});

it(`accepts and rejects 40,000 generated paths exactly like an independent validator (ACCESS_SEED=${seed})`, () => {
 const random = mulberry32(seed ^ 0x5bd1e995);
 const parts = [...hostile, '.', '..', '', '%2e%2e', '%2F', '%', '\\', '?', '#', '\0', '\t', '\r\n', '\u007f', '\u0085', '\ud83d', '\ude42', 'e\u0301', '\u212b', '\u037e', '\u0344', '\u1100\u1161',
  'x'.repeat(255), 'x'.repeat(256), 'é'.repeat(127), 'é'.repeat(128), '🙂'.repeat(63), '🙂'.repeat(64)];
 const reference = (value: string, folder: boolean) => {
  if (value.normalize('NFC') !== value || value[0] !== '/' || (value === '/' ? !folder : value.endsWith('/') !== folder)) return false;
  let total = 0, segment = '', size = 0;
  const closes = () => size > 0 && size <= 255 && segment !== '.' && segment !== '..';
  for (const [i, char] of [...value].entries()) {
   const code = char.codePointAt(0)!, width = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
   if (code < 0x20 || code >= 0x7f && code <= 0x9f || code >= 0xd800 && code <= 0xdfff || '\\%?#'.includes(char) || (total += width) > 1024) return false;
   if (char !== '/') {segment += char; size += width;} else {if (i && !closes()) return false; segment = ''; size = 0;}
  }
  return folder || closes();
 };
 let accepted = 0;
 for (let i = 0; i < 40_000; i++) {
  // Mostly good names with a few bad ones, so both outcomes stay common.
  const segments = Array.from({length: 1 + Math.floor(random() * 5)}, () => pick(random, random() < 0.8 ? hostile : parts));
  const value = (random() < 0.95 ? '/' : '') + segments.join('/') + (random() < 0.4 ? '/' : ''), folder = random() < 0.5;
  let result: string | undefined; try { result = path(value, folder); } catch { /* Rejected. */ }
  const expected = reference(value, folder);
  if ((result === value) !== expected || result !== undefined && result !== value) expect(result, JSON.stringify({value, folder})).toBe(expected ? value : undefined);
  if (expected) {accepted++; expect(posix.normalize(value)).toBe(value);}
 }
 expect(accepted).toBeGreaterThan(5_000); expect(accepted).toBeLessThan(35_000);
});

it('owns file policy SQL in a single module and forbids wildcard matching', async () => {
 for (const dir of ['src', 'web/src', 'packages/sdk/src', 'packages/cli/src', 'scripts']) {
  for (const name of await readdir(dir, {recursive: true})) {
   if (!/\.[cm]?[jt]sx?$/.test(name)) continue;
   const file = dir + '/' + name;
   const source = await readFile(file, 'utf8');
   expect(/folder_grants/i.test(source), 'retired grants table in ' + file).toBe(false);
   if (file === 'src/access.ts') expect(/\b(?:like|glob)\b/i.test(source), 'wildcard matching in ' + file).toBe(false);
   else expect(/access_rules/i.test(source), 'direct rule access in ' + file).toBe(false);
  }
 }
});
