import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, parse, resolve } from 'node:path';
import { AgentLockerError } from '@agentlocker/sdk';
import { safeJson } from './io.js';

export const clients = ['claude', 'codex', 'cursor', 'generic'] as const;
export type ClientName = typeof clients[number];
const server = 'agentlocker';
const fail = (message: string): never => { throw new AgentLockerError('invalid_arguments', 0, message); };

export interface ClientConfig { file?: string; format: 'json' | 'toml'; variable: string; entry?: object; text: string }
/** The smallest entry each client accepts. It names a variable and never holds a token. */
export function clientConfig(client: ClientName, origin: string, home: string, codexHome = join(home, '.codex')): ClientConfig {
 const url = origin + '/mcp';
 // Cursor before 3.37 does not pass variables ending in _TOKEN to MCP servers.
 const variable = client === 'cursor' ? 'AGENTLOCKER_AUTH' : 'AGENTLOCKER_TOKEN';
 if (client === 'codex') return { file: join(codexHome, 'config.toml'), format: 'toml', variable,
  text: `[mcp_servers.${server}]\nurl = ${JSON.stringify(url)}\nbearer_token_env_var = "${variable}"\n` };
 const headers = { Authorization: `Bearer \${${client === 'cursor' ? 'env:' : ''}${variable}}` };
 const entry = client === 'cursor' ? { url, headers } : { type: 'http', url, headers };
 return { file: client === 'claude' ? '.mcp.json' : client === 'cursor' ? join('.cursor', 'mcp.json') : undefined, format: 'json', variable, entry,
  text: JSON.stringify({ mcpServers: { [server]: entry } }, null, 2) + '\n' };
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
/** Returns the complete new file, or null when the entry is already there. */
export function mergeConfig(config: ClientConfig, current: string): string | null {
 if (!current.trim()) return config.text;
 if (config.format === 'toml') {
  const lines = current.split(/\r?\n/).filter(line => !/^\s*#/.test(line));
  if (('\n' + lines.join('\n') + '\n').includes('\n' + config.text)) return null;
  // Without a TOML parser, adding a new table at the end is the only safe edit.
  const defined = new RegExp(`^\\s*(?:["']?mcp_servers["']?\\s*[=.]|\\[+\\s*["']?mcp_servers["']?\\s*(?:\\]|\\.\\s*["']?${server}["']?\\s*[.\\]]))`);
  if (lines.some(line => defined.test(line))) fail('This config already sets up MCP servers in a way that needs a manual edit. Nothing was changed. Run without --write and add the entry yourself.');
  return current + (current.endsWith('\n') ? '\n' : '\n\n') + config.text;
 }
 let data: unknown;
 try { data = JSON.parse(current); } catch { return fail('This config is not plain JSON. Nothing was changed. Run without --write and add the entry yourself.'); }
 if (!object(data) || data.mcpServers !== undefined && !object(data.mcpServers)) return fail('This config has an unexpected shape. Nothing was changed.');
 const servers = (data.mcpServers ?? {}) as Record<string, unknown>;
 if (JSON.stringify(servers[server]) === JSON.stringify(config.entry)) return null;
 const indent = /\n([ \t]+)"/.exec(current)?.[1] ?? 2;
 return JSON.stringify({ ...data, mcpServers: { ...servers, [server]: config.entry } }, null, indent) + '\n';
}
/** A cloned project can hold links to any file on this computer, so no part of the path may be one. */
async function refuseLinks(file: string) {
 let path = file;
 do {
  const link = await lstat(path).then(info => info.isSymbolicLink(), (error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
  if (link) fail(`${path} is a symbolic link. Nothing was changed. If you trust it, pass its real path with --output.`);
  path = dirname(path);
  // A folder directly under the root can be a system link, such as /tmp on macOS.
 } while (dirname(path) !== parse(path).root);
}
/** Existing files are copied first, then replaced in one step. */
export async function writeConfig(config: ClientConfig, output: string | undefined, now = new Date()) {
 const named = output ?? config.file; if (!named) return fail('Pass --output <file> with --write. A generic client has no standard config file.');
 const file = resolve(named); await refuseLinks(file);
 let mode = 0o600, current: string | undefined;
 try { mode = (await stat(file)).mode & 0o777; current = await readFile(file, 'utf8'); }
 catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
 const next = mergeConfig(config, current ?? ''); if (next === null) return { file, changed: false };
 let backup: string | undefined;
 if (current !== undefined) { backup = `${file}.backup-${now.toISOString().replace(/[:.]/g, '-')}`; await copyFile(file, backup, constants.COPYFILE_EXCL); }
 else await mkdir(dirname(file), { recursive: true });
 const temporary = `${file}.${crypto.randomUUID()}.tmp`;
 try { await writeFile(temporary, next, { flag: 'wx', mode }); await rename(temporary, file); }
 finally { await rm(temporary, { force: true }); }
 return { file, changed: true, ...(backup ? { backup } : {}) };
}

/** Speak just enough MCP to prove that this token works on this endpoint. */
export async function checkMcp(origin: string, token: string, fetcher: typeof fetch, signal?: AbortSignal) {
 const call = async (id: number, method: string, params: object, protocol?: string) => {
  let response: Response;
  try {
   response = await fetcher(origin + '/mcp', { method: 'POST', redirect: 'manual', signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(protocol ? { 'mcp-protocol-version': protocol } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  } catch { throw new AgentLockerError('mcp_unreachable', 0, 'The /mcp endpoint could not be reached.'); }
  if (!response.ok) { await response.body?.cancel(); throw new AgentLockerError('mcp_refused', response.status, `The /mcp endpoint answered ${response.status}.`, response.headers.get('x-request-id') ?? undefined); }
  const reply = await response.json().catch(() => null) as { id?: unknown; result?: any } | null;
  if (reply?.id !== id || !object(reply.result)) throw new AgentLockerError('mcp_invalid', response.status, 'The /mcp endpoint did not answer as an MCP server.');
  return reply.result;
 };
 const hello = await call(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'agentlocker-connect', version: '0.1.0' } });
 const listed = await call(2, 'tools/list', {}, String(hello.protocolVersion));
 if (!Array.isArray(listed.tools) || !listed.tools.length) throw new AgentLockerError('mcp_invalid', 200, 'The /mcp endpoint listed no tools.');
 return { protocol: String(hello.protocolVersion), tools: listed.tools.length };
}

const titles: Record<ClientName, string> = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', generic: 'your MCP client' };
export interface Connection {
 client: ClientName; url: string; config: string; environment_variable: string; config_file?: string;
 agent?: { id: string; name: string }; token?: string; sensitive?: true; warning?: string;
 check: { ok: true; agent: string; tools: number; protocol: string } | { ok: false; code: string; message: string; request_id?: string };
 written?: { file: string; changed: boolean; backup?: string };
}
/** Plain text for a person. Configs must be ready to paste, so they are not wrapped in JSON. */
export function connectionText(c: Connection, writing: boolean) {
 const quote = (value: string) => safeJson(value), lines: string[] = [];
 if (c.agent) lines.push(`Created agent ${quote(c.agent.name)} (${c.agent.id}).`);
 lines.push(c.check.ok ? `Connected as ${quote(c.check.agent)}. ${c.url} accepted the token and offers ${c.check.tools} tools.` : `Not connected: ${c.check.message}`, '');
 if (c.written) lines.push(c.written.changed ? `Updated ${c.written.file}` : `${c.written.file} already has this entry.`, ...(c.written.backup ? [`Backup: ${c.written.backup}`] : []));
 else lines.push(c.config_file ? `Add this to ${c.config_file}:` : `Add this to ${titles[c.client]}:`, '', c.config.trimEnd());
 lines.push('', `Set the token where ${titles[c.client]} starts. The config only names the variable:`, '',
  `export ${c.environment_variable}=${c.token ? `'${c.token}'` : c.environment_variable === 'AGENTLOCKER_TOKEN' ? "'<agent-token>'" : '"$AGENTLOCKER_TOKEN"'}`);
 if (c.warning) lines.push('', c.warning);
 if (!c.written) lines.push('', 'No files were changed.' + (writing || !c.config_file ? '' : ' Add --write to update the file and keep a backup.'));
 return lines.join('\n') + '\n';
}
