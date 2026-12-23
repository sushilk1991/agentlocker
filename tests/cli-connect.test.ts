import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../packages/cli/src/cli';
import { clientConfig, mergeConfig } from '../packages/cli/src/connect';

const origin = 'https://locker.example.com', token = 'al_' + 'a'.repeat(64), issued = 'al_' + 'b'.repeat(64), owner = 'owner-token-canary-' + 'c'.repeat(40);
let dir: string;
beforeEach(async () => {dir = await mkdtemp(join(tmpdir(), 'agentlocker-connect-'));});
afterEach(async () => {await rm(dir, {recursive: true, force: true});});
type Call = {method: string; path: string; auth: string | null; body: any; headers: Headers};
function fixture(override: (call: Call) => Response | undefined = () => undefined, env: Record<string, string> = {}) {
 const calls: Call[] = [];
 const reply = (call: Call) => {
  if (call.path === '/api/v1/whoami') return Response.json({agent: {id: 'agent-1', name: 'Release\u001b[31m assistant'}, token: {}, grants: {}});
  if (call.path === '/mcp') return Response.json({jsonrpc: '2.0', id: call.body.id, result: call.body.method === 'initialize' ? {protocolVersion: '2025-11-25', serverInfo: {name: 'agentlocker'}} : {tools: Array.from({length: 8}, (_, i) => ({name: 'tool-' + i}))}});
  if (call.path === '/api/v1/owner/agents') return Response.json({id: 'agent-9', name: call.body.name, status: 'disabled', version: 1}, {status: 201});
  if (call.path.endsWith('/tokens')) return Response.json({id: 'token-9', token: issued}, {status: 201});
  return Response.json({version: 2, updated: true});
 };
 return {calls, async run(...args: string[]) {
  let stdout = '', stderr = '';
  const code = await runCli(['connect', ...args], {env: {HOME: dir, AGENTLOCKER_URL: origin, AGENTLOCKER_TOKEN: token, AGENTLOCKER_OWNER_TOKEN: owner, AGENTLOCKER_CONFIG: join(dir, 'none'), ...env},
   stdout: s => stdout += s, stderr: s => stderr += s, fetch: async (input, init) => {
    const request = new Request(input, init), text = await request.text(), call = {method: request.method, path: new URL(request.url).pathname, auth: request.headers.get('authorization'), headers: request.headers, body: text ? JSON.parse(text) : null};
    calls.push(call); return override(call) ?? reply(call);
   }});
  return {code, stdout, stderr, value: args.includes('--json') ? JSON.parse(stdout) : undefined};
 }};
}

describe('connect configs', () => {
 it.each([
  ['claude', '{"mcpServers":{"agentlocker":{"type":"http","url":"https://locker.example.com/mcp","headers":{"Authorization":"Bearer ${AGENTLOCKER_TOKEN}"}}}}', '.mcp.json'],
  ['cursor', '{"mcpServers":{"agentlocker":{"url":"https://locker.example.com/mcp","headers":{"Authorization":"Bearer ${env:AGENTLOCKER_AUTH}"}}}}', join('.cursor', 'mcp.json')],
  ['generic', '{"mcpServers":{"agentlocker":{"type":"http","url":"https://locker.example.com/mcp","headers":{"Authorization":"Bearer ${AGENTLOCKER_TOKEN}"}}}}', undefined],
 ] as const)('prints the exact minimal %s config, checks the token, and changes no file', async (client, json, file) => {
  const f = fixture(), result = await f.run('--client', client, '--json');
  expect(result.code).toBe(0); expect(JSON.parse(result.value.config)).toEqual(JSON.parse(json)); expect(result.value.config_file).toBe(file);
  expect(result.value.check).toEqual({ok: true, agent: 'Release\u001b[31m assistant', tools: 8, protocol: '2025-11-25'});
  expect(f.calls.map(c => [c.method, c.path, c.auth, c.body?.method])).toEqual([['GET','/api/v1/whoami','Bearer ' + token,undefined],['POST','/mcp','Bearer ' + token,'initialize'],['POST','/mcp','Bearer ' + token,'tools/list']]);
  expect(f.calls[2].headers.get('mcp-protocol-version')).toBe('2025-11-25'); expect(f.calls[1].headers.get('accept')).toBe('application/json, text/event-stream');
  expect(result.stdout.includes(token)).toBe(false); expect(result.stdout.includes(owner)).toBe(false); expect(await readdir(dir)).toEqual([]);
 });
 it('prints a Codex table ready to paste, with terminal codes made harmless', async () => {
  const result = await fixture().run('--client', 'codex');
  expect(result.stdout).toContain(`Add this to ${join(dir, '.codex', 'config.toml')}:\n\n[mcp_servers.agentlocker]\nurl = "https://locker.example.com/mcp"\nbearer_token_env_var = "AGENTLOCKER_TOKEN"\n`);
  expect(result.stdout).toContain("export AGENTLOCKER_TOKEN='<agent-token>'"); expect(result.stdout).toContain('No files were changed. Add --write'); expect(result.stdout).not.toContain('\u001b'); expect(result.stdout.includes(token)).toBe(false);
  expect(clientConfig('codex', origin, dir, '/custom').file).toBe('/custom/config.toml');
 });
 it.each([
  [['--client','vim']], [[]], [['--client','claude','--folder','/a/']], [['--client','claude','--output','x']], [['--client','generic','--write']],
  [['--client','claude','--name','A']], [['--client','claude','--name','A','--folder','/a/','--access','admin']], [['--client','claude','extra']],
 ])('rejects %j before any request', async args => {
  const f = fixture(), result = await f.run(...args, '--json'); expect(result.code).toBe(1); expect(result.value.error.code).toBe('invalid_arguments'); expect(f.calls).toEqual([]);
 });
});

describe('connect checks', () => {
 it('fails clearly, and writes nothing, when the token or endpoint is wrong', async () => {
  const unauthorized = await fixture(() => Response.json({error: {code: 'unauthorized', message: 'unauthorized'}, request_id: 'r1'}, {status: 401})).run('--client', 'claude', '--write', '--output', join(dir, 'out.json'), '--json');
  expect(unauthorized).toMatchObject({code: 1, value: {error: {code: 'unauthorized'}, request_id: 'r1'}});
  for (const [reply, code] of [[() => new Response('no', {status: 401}), 'mcp_refused'], [() => new Response(null, {status: 302, headers: {location: 'https://elsewhere.example.com'}}), 'mcp_refused'], [() => new Response('<html>'), 'mcp_invalid'],
   [() => Response.json({jsonrpc: '2.0', id: 99, result: {}}), 'mcp_invalid'], [() => {throw new Error('secret ' + token);}, 'mcp_unreachable']] as const) {
   const result = await fixture(call => call.path === '/mcp' ? reply() : undefined).run('--client', 'claude', '--write', '--output', join(dir, 'out.json'), '--json');
   expect(result.code).toBe(1); expect(result.value.error.code).toBe(code); expect((result.stdout + result.stderr).includes(token)).toBe(false);
  }
  expect(await readdir(dir)).toEqual([]);
 });
});

describe('connect with a new agent', () => {
 it('creates it off, scopes it, then turns it on and shows its token once', async () => {
  const f = fixture(), result = await f.run('--client', 'claude', '--name', 'Release assistant', '--folder', '/Projects/', '--folder', '/Research/', '--access', 'edit', '--expires-in', '3600', '--json');
  expect(result.code).toBe(0);
  expect(f.calls.slice(0, 4).map(c => [c.method, c.path, c.body])).toEqual([
   ['POST','/api/v1/owner/agents',{name: 'Release assistant', description: 'Connected with claude'}],
   ['PUT','/api/v1/owner/agents/agent-9/grants',{expected_version: 1, folders: ['/Projects/','/Research/'].map(prefix => ({prefix, read: true, write: true, delete: true})), secrets: []}],
   ['POST','/api/v1/owner/agents/agent-9/tokens',{label: 'claude on this computer', lifetime_ms: 3600000}], ['PATCH','/api/v1/owner/agents/agent-9',{status: 'enabled'}]]);
  // The owner token creates the agent. Only the new agent token reaches MCP.
  expect(f.calls.map(c => c.auth)).toEqual([...Array(4).fill('Bearer ' + owner), ...Array(3).fill('Bearer ' + issued)]);
  expect(result.value).toMatchObject({token: issued, sensitive: true, agent: {id: 'agent-9'}}); expect(result.value.config.includes(issued)).toBe(false); expect(result.stdout.includes(owner)).toBe(false);
  const human = await fixture().run('--client', 'cursor', '--name', 'A', '--folder', '/a/'); expect(human.stdout.split(issued)).toHaveLength(2); expect(human.stdout).toContain(`export AGENTLOCKER_AUTH='${issued}'`);
 });
 it('defaults to read only for seven days', async () => {
  const f = fixture(); await f.run('--client', 'generic', '--name', 'Reader', '--folder', '/a/', '--json');
  expect(f.calls[1].body.folders).toEqual([{prefix: '/a/', read: true, write: false, delete: false}]); expect(f.calls[2].body.lifetime_ms).toBe(7 * 86400000);
 });
 it('leaves a half-made agent off and names it; keeps the token when only the check fails', async () => {
  const f = fixture(call => call.path.endsWith('/grants') ? Response.json({error: {code: 'invalid_path', message: 'invalid path'}, request_id: 'r2'}, {status: 400}) : undefined);
  const stopped = await f.run('--client', 'claude', '--name', 'A', '--folder', 'bad', '--json');
  expect(stopped.code).toBe(1); expect(stopped.value.error.message).toContain('agent-9'); expect(f.calls.some(c => c.method === 'PATCH' || c.path.endsWith('/tokens'))).toBe(false);
  const unchecked = await fixture(call => call.path === '/mcp' ? new Response(null, {status: 503}) : undefined).run('--client', 'claude', '--name', 'A', '--folder', '/a/', '--write', '--output', join(dir, 'x'), '--json');
  expect(unchecked).toMatchObject({code: 1, value: {token: issued, check: {ok: false, code: 'mcp_refused'}}}); expect(unchecked.value).not.toHaveProperty('written'); expect(await readdir(dir)).toEqual([]);
 });
});

describe('connect --write', () => {
 it('merges, backs up the exact original, keeps its mode, and is safe to repeat', async () => {
  const file = join(dir, 'mcp.json'), original = '{\n    "mcpServers": {"other": {"command": "x"}},\n    "keep": true\n}\n';
  await writeFile(file, original); await chmod(file, 0o640);
  const {value} = await fixture().run('--client', 'claude', '--write', '--output', file, '--json');
  expect(value.written.changed).toBe(true); expect(await readFile(value.written.backup, 'utf8')).toBe(original); expect((await stat(file)).mode & 0o777).toBe(0o640);
  const saved = await readFile(file, 'utf8'); expect(saved).toContain('\n    "keep": true'); expect(saved.includes(token)).toBe(false);
  expect(JSON.parse(saved)).toEqual({mcpServers: {other: {command: 'x'}, agentlocker: JSON.parse(value.config).mcpServers.agentlocker}, keep: true});
  const again = await fixture().run('--client', 'claude', '--write', '--output', file, '--json'); expect(again.value.written).toEqual({file: value.written.file, changed: false});
  expect((await readdir(dir)).sort()).toEqual(['mcp.json', value.written.backup.split('/').at(-1)].sort());
 });
 it.each([
  ['the config file', 'claude', '.mcp.json', '../outside/mcp.json'], ['a relative output', 'claude', 'config.json', '../outside/mcp.json', 'config.json'],
  ['its folder', 'cursor', '.cursor', '../outside'], ['a parent folder', 'claude', 'a', '../outside', 'a/b/mcp.json'],
  ['a broken link', 'claude', '.mcp.json', '../outside/missing.json'], ['a link inside the project', 'claude', '.mcp.json', 'package.json'],
 ] as const)('refuses a symbolic link in a project and changes nothing: %s', async (_name, client, link, target, output?: string) => {
  const outside = join(dir, 'outside'), project = join(dir, 'project'), secret = '{"private": "value",\n "mcpServers": {}}';
  await mkdir(join(outside, 'b'), {recursive: true}); await mkdir(project);
  for (const file of [join(outside, 'mcp.json'), join(outside, 'b', 'mcp.json'), join(project, 'package.json')]) await writeFile(file, secret);
  await symlink(target, join(project, link));
  const before = await readdir(dir, {recursive: true}), cwd = vi.spyOn(process, 'cwd').mockReturnValue(project);
  try {
   const result = await fixture().run('--client', client, '--write', ...(output ? ['--output', output] : []), '--json');
   expect(result.code).toBe(1); expect(result.value.error.code).toBe('invalid_arguments');
   expect(result.value.error.message).toContain(`${join(project, link)} is a symbolic link. Nothing was changed.`); expect(result.stdout.includes('private')).toBe(false);
   const created = await fixture().run('--client', client, '--name', 'A', '--folder', '/a/', '--write', ...(output ? ['--output', output] : []), '--json');
   expect(created.value).toMatchObject({token: issued, warning: expect.stringContaining('is a symbolic link')}); expect(created.value).not.toHaveProperty('written');
  } finally {cwd.mockRestore();}
  expect(await readdir(dir, {recursive: true})).toEqual(before); expect((await lstat(join(project, link))).isSymbolicLink()).toBe(true);
  for (const file of [join(outside, 'mcp.json'), join(outside, 'b', 'mcp.json'), join(project, 'package.json')]) expect(await readFile(file, 'utf8')).toBe(secret);
 });
 it('creates a missing Codex config, then appends without touching other tables', async () => {
  const first = await fixture().run('--client', 'codex', '--write', '--json'), file = join(dir, '.codex', 'config.toml');
  expect(first.value.written.backup).toBeUndefined(); expect(await readFile(file, 'utf8')).toBe(first.value.config);
  const original = 'model = "x" # keep\n\n[projects."/code/agentlocker"]\ntrust_level = "trusted"\n\n[mcp_servers.other]\ncommand = "y"'; await writeFile(file, original);
  const second = await fixture().run('--client', 'codex', '--write', '--json'); expect(await readFile(file, 'utf8')).toBe(original + '\n\n' + first.value.config); expect(await readFile(second.value.written.backup, 'utf8')).toBe(original);
  expect((await fixture().run('--client', 'codex', '--write', '--json')).value.written.changed).toBe(false);
 });
 it.each([
  ['cursor', '{ // comment\n "mcpServers": {} }'], ['cursor', '[]'], ['cursor', '{"mcpServers": []}'],
  ['codex', 'mcp_servers = { a = { command = "x" } }'], ['codex', '[mcp_servers]\na = { command = "x" }'], ['codex', '[mcp_servers.agentlocker]\nurl = "https://old.example.com/mcp"'], ['codex', '[ "mcp_servers" . "agentlocker" ]\nurl = "x"'], ['codex', '[mcp_servers.agentlocker.env]\nA = "b"'],
 ] as const)('leaves a %s config it cannot edit safely exactly as it was: %s', async (client, original) => {
  const file = join(dir, 'config'); await mkdir(dir, {recursive: true}); await writeFile(file, original);
  const result = await fixture().run('--client', client, '--write', '--output', file, '--json');
  expect(result.value.error.code).toBe('invalid_arguments'); expect(await readFile(file, 'utf8')).toBe(original); expect(await readdir(dir)).toEqual(['config']);
 });
 it('ignores commented examples and replaces an outdated JSON entry only with a backup', async () => {
  const codex = clientConfig('codex', origin, dir); expect(mergeConfig(codex, '# [mcp_servers.agentlocker]\n')).toContain(codex.text);
  const file = join(dir, 'c.json'), old = '{"mcpServers":{"agentlocker":{"url":"https://old.example.com/mcp"}}}'; await writeFile(file, old);
  const {value} = await fixture().run('--client', 'cursor', '--write', '--output', file, '--json'); expect(await readFile(value.written.backup, 'utf8')).toBe(old); expect(await readFile(file, 'utf8')).toBe(value.config);
 });
});
