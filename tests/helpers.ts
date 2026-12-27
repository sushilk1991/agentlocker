import { existsSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Miniflare, type Request as RuntimeRequest, type Response as RuntimeResponse } from 'miniflare';
import { build } from 'esbuild';
import type { Context, Env, Identity } from '../src/types';
import { buildWeb } from './build-web';

// Wrangler splits the files exactly as a deployment does. Importing it is slow,
// so the first test file in a run saves the result for the rest.
async function migrationQueries(name: string): Promise<string[]> {
 const saved = process.env.AL_TEST_RUN && join(process.env.AL_TEST_RUN, name + '.json');
 if (saved && existsSync(saved)) return JSON.parse(await readFile(saved, 'utf8'));
 const {unstable_splitSqlQuery} = await import('wrangler');
 const queries = unstable_splitSqlQuery(await readFile(`migrations/${name}`, 'utf8'));
 if (saved) await writeFile(saved, JSON.stringify(queries));
 return queries;
}
export async function applyMigration(db: D1Database, ...names: string[]) {
 const queries = (await Promise.all(names.map(migrationQueries))).flat();
 await db.batch(queries.map(query => db.prepare(query)));
}

export async function database(migrate = true, worker = false, outbound?: (request: RuntimeRequest) => Promise<RuntimeResponse>, origin = 'https://locker.example.com') {
 const bindings = {OWNER_TOKEN: 'owner-canary-' + 'a'.repeat(64), LOCKER_ENCRYPTION_KEY: btoa('k'.repeat(32)),
  ENCRYPTION_KEY_VERSION: '1', PUBLIC_ORIGIN: origin, DEPLOYMENT_ID: 'test-deployment-id'};
 if (worker) await buildWeb();
 const script = worker ? (await build({entryPoints: ['src/index.ts'], bundle: true, write: false, format: 'esm', platform: 'browser'})).outputFiles[0].text
  : 'export default { fetch() { return new Response("test"); } };';
 const runtime = new Miniflare({
  modules: true, cf: false,
  ...(origin.startsWith('http:')?{host:'127.0.0.1',port:Number(new URL(origin).port)}:{}),
  script, bindings,
  ...(worker ? {assets: {directory: "dist-web", binding: "ASSETS", routerConfig: {has_user_worker: true, invoke_user_worker_ahead_of_assets: true}}} : {}),
  compatibilityDate: '2025-10-14',
  d1Databases: ['DB'],
  r2Buckets: ['FILES'],
  ...(outbound ? {outboundService: outbound} : {}),
 });
 const db = await runtime.getD1Database('DB') as unknown as D1Database;
 if (migrate) {
  // Use the actual SQL files, including their constraints, indexes, and triggers.
  await applyMigration(db, ...(await readdir('migrations')).filter(x => x.endsWith('.sql')).sort());
 }
 const env = {
  DB: db, FILES: await runtime.getR2Bucket('FILES') as unknown as R2Bucket, OWNER_TOKEN: 'owner-canary-' + 'a'.repeat(64),
  LOCKER_ENCRYPTION_KEY: btoa('k'.repeat(32)), ENCRYPTION_KEY_VERSION: '1',
  PUBLIC_ORIGIN: origin, DEPLOYMENT_ID: 'test-deployment-id',
 } satisfies Env;
 const context = (actor: Identity = {kind: 'owner', name: 'Owner'}): Context => ({
  env, actor, requestId: crypto.randomUUID(), ctx: {waitUntil() {}} as unknown as ExecutionContext,
 });
 if (migrate) await db.prepare(`INSERT INTO settings(id,deployment_id,public_origin,setup_complete,created_at,updated_at,keys_enabled)
  VALUES(1,?,?,1,0,0,1)`).bind(env.DEPLOYMENT_ID, env.PUBLIC_ORIGIN).run();
 return {runtime, db, env, context};
}

export function bearer(token: string, url = 'https://locker.example.com/api/v1/files', origin?: string) {
 return new Request(url, {headers: {authorization: `Bearer ${token}`, ...(origin ? {origin} : {})}});
}

/** Opt into the legacy destructive-action policy for approval exercises. */
export async function askEverywhere(db: D1Database) {
 await db.prepare(`INSERT OR IGNORE INTO approval_rules VALUES
  ('ask-delete','file.delete','/',NULL,1,0),('ask-replace','file.replace','/',NULL,1,0)`).run();
}
