// Pure, so the web app can show the same config that `connect` writes.
export const clients = ['claude', 'codex', 'cursor', 'generic'] as const;
export type ClientName = typeof clients[number];
export const server = 'agentlocker';
/** The smallest entry each client accepts. It names a variable and never holds a token. */
export function clientEntry(client: ClientName, origin: string): {format: 'json' | 'toml'; variable: string; entry?: object; text: string} {
 const url = origin + '/mcp';
 // Cursor before 3.37 does not pass variables ending in _TOKEN to MCP servers.
 const variable = client === 'cursor' ? 'AGENTLOCKER_AUTH' : 'AGENTLOCKER_TOKEN';
 if (client === 'codex') return { format: 'toml', variable, text: `[mcp_servers.${server}]\nurl = ${JSON.stringify(url)}\nbearer_token_env_var = "${variable}"\n` };
 const headers = { Authorization: `Bearer \${${client === 'cursor' ? 'env:' : ''}${variable}}` };
 const entry = client === 'cursor' ? { url, headers } : { type: 'http', url, headers };
 return { format: 'json', variable, entry, text: JSON.stringify({ mcpServers: { [server]: entry } }, null, 2) + '\n' };
}
