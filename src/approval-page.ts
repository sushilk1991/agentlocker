import { visibleText } from './security';
import type { Row } from './types';

// One static page for a phone. No script, no remote assets, no request text in
// the title: link previews fetch this page and must learn nothing from it.
export interface Detail {label: string; value?: string; code?: string; block?: string; note?: string}
interface Approval {title: string; agent: string; task: string; details: Detail[]; expires: number; digest: string; approve: string; deny: string}

/** The same short wording is used in notifications and on the page. */
export function describe(a: Row, input: any) {
 const request = input.request;
 if (a.operation==='proxy.request') return {title:'Send this request?',ask:'send a request',subject:`${request.method} ${request.hostname} with key ${input.secret}`};
 if (a.operation==='file.write') return a.target_revision ? {title:'Replace this file?',ask:'replace a file',subject:a.target} : {title:'Create this file?',ask:'create a file',subject:a.target};
 if (a.operation==='file.delete') return {title:'Delete this file?',ask:'delete a file',subject:a.target};
 if (a.operation==='file.read') return {title:'Let the agent read this file?',ask:'read a file',subject:a.target};
 if (a.operation==='files.list') return input.parameters?.q===undefined ? {title:'Let the agent list this folder?',ask:'list a folder',subject:a.target} : {title:'Let the agent search this folder?',ask:'search a folder',subject:a.target};
 if (a.operation==='secrets.list') return {title:'Let the agent list its keys?',ask:'list its keys',subject:'Key names and hosts only'};
 return {title:'Approve this action?',ask:a.operation.replaceAll('.',' '),subject:a.target};
}

const escapes: Record<string,string> = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const text = (value: string) => visibleText(value).replace(/[&<>"']/g,character=>escapes[character]);
const icon = (path: string) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const lock = icon('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>');
const check = icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>'), cross = icon('<path d="M6 6l12 12M18 6L6 18"/>');

// Tokens match web/src/style.css. The page must not depend on the web build.
const css = `
:root{color-scheme:light dark;--bg:#FAFAFA;--card:#FFF;--wash:#F2F2F3;--border:#E5E5E7;--strong:#909098;--fg:#17171A;--muted:#63636B;--accent:#3A5CCC;--on:#FFF;--danger:#C2372B}
@media(prefers-color-scheme:dark){:root{--bg:#0F0F11;--card:#17171A;--wash:#222226;--border:#2A2A2F;--strong:#68686F;--fg:#EDEDEF;--muted:#A0A0A8;--accent:#8EA6FF;--on:#0B1024;--danger:#FF7A6E}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/24px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:520px;margin:0 auto;padding:24px 16px calc(24px + env(safe-area-inset-bottom))}
.brand{display:flex;align-items:center;gap:8px;margin:0 0 24px;color:var(--muted);font-size:14px;line-height:20px}
h1{margin:0;font-size:24px;line-height:32px;font-weight:600;text-wrap:balance}
p{margin:4px 0 0;color:var(--muted);overflow-wrap:anywhere}
p b{color:var(--fg);font-weight:600}
dl{margin:24px 0 0;border:1px solid var(--border);border-radius:12px;background:var(--card)}
dl>div{padding:12px 16px}
dl>div+div{border-top:1px solid var(--border)}
dt{color:var(--muted);font-size:14px;line-height:20px}
dd{margin:0;overflow-wrap:anywhere}
dd small{display:block;margin-top:4px;color:var(--muted);font-size:14px;line-height:20px}
code,pre{font:14px/20px ui-monospace,"SF Mono",Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
pre{max-height:240px;margin:8px 0 0;padding:12px;overflow:auto;border-radius:8px;background:var(--wash)}
.id dd{margin-top:4px;line-height:16px}
.id code{color:var(--muted);font-size:12px;line-height:16px}
.actions{position:sticky;bottom:0;display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px -16px 0;padding:8px 16px calc(16px + env(safe-area-inset-bottom));background:var(--bg);box-shadow:0 -8px 8px -4px var(--bg)}
form{margin:0}
button,.open{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:48px;padding:8px 16px;border:1px solid var(--strong);border-radius:8px;background:var(--card);color:var(--fg);font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.approve{border-color:var(--accent);background:var(--accent);color:var(--on)}
.deny{color:var(--danger)}
.note{font-size:14px;line-height:20px}
.note a{color:var(--accent)}
.open{margin-top:24px}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}`;

function html(status: number, body: string) {
 const nonce = btoa(crypto.randomUUID());
 return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex, nofollow"><title>Agent Locker</title><style nonce="${nonce}">${css}</style></head><body><main><p class="brand">${lock}Agent Locker</p>${body}</main></body></html>`,{status,headers:{
  'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow',
  // `no-referrer` would make browsers send `Origin: null` with the form.
  'referrer-policy':'same-origin',
  'content-security-policy':`default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
 }});
}
export function noticePage(status: number, title: string, message: string) {
 return html(status,`<h1>${text(title)}</h1><p role="status">${text(message)}</p><a class="open" href="/approvals">Open Agent Locker</a>`);
}
export function approvalPage(a: Approval) {
 const minutes = Math.max(1,Math.round((a.expires-Date.now())/60000));
 const fields = a.details.map(({label,value,code,block,note})=>`<div><dt>${text(label)}</dt><dd>${
  value===undefined?'':`<bdi>${text(value)}</bdi>`}${code===undefined?'':`<code>${text(code)}</code>`}${
  block===undefined?'':`<pre tabindex="0">${text(block)}</pre>`}${note?`<small>${text(note)}</small>`:''}</dd></div>`).join('');
 const form = (action: string, name: string, mark: string, label: string) =>
  `<form method="post" action="${text(action)}"><input type="hidden" name="digest" value="${text(a.digest)}"><button class="${name}">${mark}${label}</button></form>`;
 return html(200,`<h1>${text(a.title)}</h1><p>Asked by <b><bdi>${text(a.agent)}</bdi></b>${a.task?` for <bdi>${text(a.task)}</bdi>`:''}</p>
<p>Expires in ${minutes} minute${minutes===1?'':'s'}, at ${new Date(a.expires).toISOString().slice(11,16)} UTC</p>
<dl>${fields}<div class="id"><dt>Request digest</dt><dd><code>${text(a.digest)}</code></dd></div></dl>
<div class="actions">${form(a.deny,'deny',cross,'Deny')}${form(a.approve,'approve',check,'Approve')}</div>
<p class="note">This link works once. <a href="/approvals">Open the full review</a> to see everything.</p>`);
}
