import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decisionStatement, unpackAccess, verdict } from '../src/access';
import { mulberry32, permissions, seed } from './access-reference';
import { applyMigration, database } from './helpers';

describe('Drive migration from schema 4', () => {
 let f: Awaited<ReturnType<typeof database>>;
 beforeEach(async () => {
  f = await database(false);
  for (const file of ['0001_initial.sql', '0002_core_guards.sql', '0003_file_storage.sql', '0004_approvals.sql']) {
   await applyMigration(f.db, file);
  }
 });
 afterEach(async () => { await f?.runtime.dispose(); });
 const upgrade = () => applyMigration(f.db, '0005_access_rules.sql');
 const setup = () => f.db.prepare(`INSERT INTO settings(id,deployment_id,public_origin,setup_complete,config_version,created_at,updated_at)
  VALUES(1,'test','https://locker.example.com',1,12,0,0)`).run();

 it(`preserves 8,370 legacy permission decisions (ACCESS_SEED=${seed})`, async () => {
  await setup();
  const random = mulberry32(seed);
  const now = Date.now();
  const folders = ['/', '/proj/', '/projects/', '/proj/a/', '/a/', '/a/b/', '/a_b/', '/aXb/', '/A/', '/🙂/', '/café/', '/a*/', '/[x]/', '/doc/', '/doc/b/'];
  const targets = folders.flatMap(prefix => [prefix, prefix + 'a', prefix + 'nested/café.md']);
  const agents = Array.from({length: 62}, (_, index) => {
   const id = 'a' + index;
   const status = index === 0 ? 'revoked' : random() < 0.1 ? 'disabled' : 'enabled';
   const expired = random() < 0.15;
   const grants = folders.map((prefix, j) => {
    const bits = j === 0 && index === 0 ? 7 : j === 1 && index === 0 ? 0 : Math.floor(random() * 8);
    const expires = [null, now - 3600000, now + 3600000][Math.floor(random() * 3)];
    return {prefix, expires, read: !!(bits & 1), write: !!(bits & 2), delete: !!(bits & 4)};
   });
   return {id, status, expired, grants};
  });
  for (const a of agents) {
   await f.db.batch([
    f.db.prepare('INSERT INTO agents(id,name,status,created_at) VALUES(?,?,?,0)').bind(a.id, a.id, a.status),
    f.db.prepare(`INSERT INTO agent_tokens(id,agent_id,token_hash,prefix,label,created_at,expires_at,revoked_at)
     VALUES(?,?,lower(hex(randomblob(32))),'fixture','test',?,?,?)`).bind('t' + a.id, a.id, now - 7200000,
      now + (a.expired ? -3600000 : 3600000), a.status === 'revoked' ? now : null),
    ...a.grants.map(g => f.db.prepare(`INSERT INTO folder_grants(id,agent_id,prefix,read,write,"delete",expires_at,version,created_at)
     VALUES(?,?,?,?,?,?,?,3,0)`).bind(a.id + g.prefix, a.id, g.prefix, +g.read, +g.write, +g.delete, g.expires)),
   ]);
  }
  await upgrade();
  expect(await f.db.prepare('SELECT version FROM schema_version').first('version')).toBe(5);
  expect(await f.db.prepare('SELECT keys_enabled FROM settings').first('keys_enabled')).toBe(0);
  await expect(f.db.prepare('SELECT * FROM folder_grants').all()).rejects.toThrow('no such table');
  const archived = await f.db.prepare(`SELECT id,agent_id,prefix AS resource,read,write,"delete",expires_at,version,created_at
   FROM folder_grants_0004 WHERE read+write+"delete">0 ORDER BY id`).all();
  const migrated = await f.db.prepare(`SELECT id,agent_id,resource,read,write,"delete",expires_at,version,created_at
   FROM access_rules WHERE source='migrated' AND effect='allow' ORDER BY id`).all();
  expect(migrated.results).toEqual(archived.results);
  expect(migrated.results.some(r => r.agent_id === 'a0')).toBe(true);
  expect(migrated.results.length).toBeLessThan(agents.length * folders.length);
  for (const a of agents) {
   const c = f.context({kind:'agent', agentId:a.id, tokenId:'t' + a.id, name:a.id});
   const rows = await f.db.batch<Record<string, number>>(targets.map(p => decisionStatement(c, p)));
   for (const [i, target] of targets.entries()) {
    const access = unpackAccess(rows[i].results[0]);
    for (const perm of permissions) {
     const legacy = a.status === 'enabled' && !a.expired && a.grants.some(g =>
      g[perm] && target.startsWith(g.prefix) && (g.expires === null || g.expires > now));
     const actual = verdict(access, perm).ok;
     if (actual !== legacy) expect(actual, `${a.id} ${perm} ${target}`).toBe(legacy);
    }
   }
  }
 }, 120_000);

 it('preserves earlier policies, opts existing lockers into both safeguards and keeps stored keys enabled', async () => {
  await setup();
  await f.db.prepare("INSERT INTO approval_rules(id,operation,prefix,version,created_at) VALUES('old','file.read','/old/',4,0)").run();
  await f.db.prepare(`INSERT INTO secrets(id,name,encrypted_value,nonce,key_version,injection_header,scheme,created_at,updated_at)
   VALUES('fixture','example','','','1','authorization','bearer',0,0)`).run();
  await upgrade();
  expect((await f.db.prepare('SELECT operation,prefix,version FROM approval_rules ORDER BY operation').all()).results).toEqual([
   {operation:'file.delete', prefix:'/', version:12}, {operation:'file.read', prefix:'/old/', version:4},
   {operation:'file.replace', prefix:'/', version:12},
  ]);
  expect(await f.db.prepare('SELECT keys_enabled FROM settings').first('keys_enabled')).toBe(1);
 });

 it('leaves both approvals and keys off for a fresh locker', async () => {
  await upgrade();
  await setup();
  expect(await f.db.prepare('SELECT keys_enabled FROM settings').first('keys_enabled')).toBe(0);
  expect((await f.db.prepare('SELECT * FROM approval_rules').all()).results).toEqual([]);
 });

 it('rejects malformed rules, duplicate rows, global allows and new rules for revoked agents', async () => {
  await upgrade();
  await f.db.prepare("INSERT INTO agents(id,name,status,created_at) VALUES('a','a','enabled',0),('b','b','revoked',0)").run();
  const insert = (agent: string | null, resource: string, effect = 'deny', read = 0, expiry: number | null = null) =>
   f.db.prepare(`INSERT INTO access_rules(id,agent_id,resource,effect,read,expires_at,version,created_at)
    VALUES(lower(hex(randomblob(16))),?,?,?,?,?,1,0)`).bind(agent, resource, effect, read, expiry).run();
  await insert('a', '/x', 'allow', 1);
  await insert(null, '/x');
  await expect(insert('a', '/x')).rejects.toThrow('UNIQUE');
  await expect(insert(null, '/x')).rejects.toThrow('UNIQUE');
  await expect(insert('a', '/y', 'deny', 1)).rejects.toThrow('CHECK');
  await expect(insert('a', '/y', 'deny', 0, 1)).rejects.toThrow('CHECK');
  await expect(insert('a', '/y', 'allow')).rejects.toThrow('CHECK');
  await expect(insert(null, '/y', 'allow', 1)).rejects.toThrow('CHECK');
  await expect(insert('a', 'relative')).rejects.toThrow('CHECK');
  await expect(insert('a', '/y//x')).rejects.toThrow('CHECK');
  await expect(insert('b', '/y')).rejects.toThrow('agent_revoked');
  await expect(insert('unknown', '/y')).rejects.toThrow('FOREIGN KEY');
 });
});
