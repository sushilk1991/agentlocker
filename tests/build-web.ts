import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// One temporary folder per run holds work that test files share.
export default function setup() {
 const folder = mkdtempSync(join(tmpdir(), 'agentlocker-tests-'));
 process.env.AL_TEST_RUN = folder;
 return () => rmSync(folder, {recursive: true, force: true});
}

// Only tests that serve the web app need it. The first one in each run builds it,
// so a stale build is never tested. Scripts build it themselves.
export async function buildWeb() {
 const run = process.env.AL_TEST_RUN;
 if (!run || existsSync(join(run, 'web'))) return;
 const {build} = await import('vite'), previous = process.env.NODE_ENV;
 process.env.NODE_ENV = 'production';
 try {await build({ configFile: 'vite.config.ts', logLevel: 'warn' });}
 finally {if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;}
 writeFileSync(join(run, 'web'), '');
}
