import { glazeFor, glazes, keyCut } from './pass';
import { visibleText } from './security';

// One static page for a phone. No script, no remote assets, no request text in
// the title: link previews fetch this page and must learn nothing from it.
// Everything that moves is CSS, and stops for people who ask for less motion.
export interface Detail {label: string; value?: string; code?: string; block?: string; note?: string}
export interface Asker {id: string; name: string; task: string; order: number}
interface Approval {title: string; asker: Asker; details: Detail[]; created: number; expires: number; digest: string; approve: string; deny: string}

const escapes: Record<string,string> = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const text = (value: string) => visibleText(value).replace(/[&<>"']/g,character=>escapes[character]);
const icon = (path: string, className = '') => `<svg viewBox="0 0 24 24"${className && ` class="${className}"`} fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const lock = icon('<path d="M7.5 11V8a4.5 4.5 0 0 1 9 0v3"/><rect x="5" y="11" width="14" height="10" rx="3.5"/>');
const tick = '<path pathLength="1" d="M5.5 12.5l4.5 4.5L18.5 7.5"/>', bar = '<path d="M7 12h10"/>';

// Tokens match web/src/style.css. The page must not depend on the web build.
const css = `
:root{color-scheme:light dark;--bg:#ECEEF1;--card:#FFF;--wash:#F3F5F7;--border:#DBDFE4;--fg:#14161A;--muted:#565D68;--danger:#B92338;--lift:inset 0 1px 0 #fff,0 0 0 1px #10182810,0 20px 36px -26px #10182859;--glaze:#D3D6DB;--deep:#BCC1C9;--ink:#1B1E23;
--spring:linear(0,.009,.035 2.1%,.141,.281 6.7%,.723 12.9%,.938 16.7%,1.017,1.077,1.121,1.149 24.3%,1.159,1.163,1.161,1.154 29.9%,1.129 32.8%,1.051 39.6%,1.017 43.1%,.991,.977 51%,.974 53.8%,.975 57.1%,.997 69.8%,1.003 76.9%,1);--ease:cubic-bezier(.2,.8,.2,1)}
@media(prefers-color-scheme:dark){:root{--bg:#0D0E11;--card:#191B20;--wash:#22252C;--border:#2D313A;--fg:#F0F1F3;--muted:#A3A9B4;--danger:#FF8791;--lift:inset 0 1px 0 #ffffff17,0 0 0 1px #ffffff0a}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:17px/24px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-variant-numeric:tabular-nums;-webkit-text-size-adjust:100%}
main{display:flex;flex-direction:column;max-width:460px;min-height:100dvh;margin:0 auto;padding:max(14px,env(safe-area-inset-top)) 16px calc(20px + env(safe-area-inset-bottom))}
.brand{display:flex;align-items:center;justify-content:center;gap:6px;margin:0 0 14px;color:var(--muted);font-size:14px;line-height:20px;font-weight:600}
svg{flex-shrink:0}.brand svg{width:16px;height:16px}
h1,.name{font-family:ui-rounded,system-ui,-apple-system,"Segoe UI",sans-serif}
h1{margin:0;font-size:29px;line-height:34px;font-weight:750;letter-spacing:-.02em;text-wrap:balance}
p{margin:4px 0 0;color:var(--muted);overflow-wrap:anywhere;text-wrap:pretty}
.pass{position:relative;isolation:isolate;flex-shrink:0;min-height:176px;padding:16px 18px 74px;overflow:hidden;border-radius:26px;color:var(--ink);overflow-wrap:anywhere;view-transition-name:pass;
background:radial-gradient(120% 90% at 30% -25%,color-mix(in oklch,var(--glaze) 52%,white),transparent 65%),linear-gradient(165deg,var(--glaze),var(--deep));
box-shadow:inset 0 1.5px 0 #ffffff9c,inset 0 0 0 1px #ffffff30,inset 0 -12px 20px -12px color-mix(in oklch,var(--deep) 55%,black),0 20px 30px -20px color-mix(in oklch,var(--deep) 70%,black)}
.top{display:flex;align-items:center;justify-content:space-between}
.slot{width:48px;height:10px;border-radius:9px;background:var(--bg);box-shadow:inset 0 2px 2px #0007,0 1px 0 #ffffff59}
.led{display:flex;align-items:center;gap:6px;padding:3px 11px 3px 9px;border-radius:99px;background:#101216;color:#F0F1F3;font-size:13px;line-height:19px;font-weight:600}
.led::before{content:"";width:8px;height:8px;border-radius:9px;background:var(--led,#FFB52E);box-shadow:0 0 9px 2px var(--led,#FFB52E)}
.name{margin:12px 0 0;color:inherit;font-size:26px;line-height:30px;font-weight:750;letter-spacing:-.02em}
.task{color:inherit;margin-top:2px;font-size:16px;line-height:21px}
.key{position:absolute;z-index:-1;left:18px;bottom:12px;width:206px;overflow:visible}
.key path{fill:color-mix(in oklch,var(--deep) 78%,black);opacity:.5;filter:drop-shadow(0 1.2px 0 #ffffff8c)}
.question{display:flex;align-items:center;gap:14px;margin:22px 4px 0}
.question>div{flex:1;min-width:0}
.ring{position:relative;display:grid;place-items:center;width:64px;height:64px;flex-shrink:0;font-size:15px;font-weight:650}
.ring svg{position:absolute;inset:0;transform:rotate(-90deg)}
.ring circle{fill:none;stroke:var(--border);stroke-width:4}
.ring .left{stroke:#E39300;stroke-linecap:round;stroke-dasharray:1}
.ring b{font-weight:650;counter-reset:m var(--m) s var(--s)}
.ring b::after{content:counter(m) ":" counter(s,decimal-leading-zero)}
dl{margin:18px 0 0;border-radius:22px;background:var(--card);box-shadow:var(--lift)}
dl>div{padding:12px 18px}
dl>div+div{border-top:1px solid var(--border)}
dt{color:var(--muted);font-size:14px;line-height:20px}
dd{margin:1px 0 0;overflow-wrap:anywhere}
dd small{display:block;margin-top:4px;color:var(--muted);font-size:14px;line-height:20px}
code,pre{font:15px/22px ui-monospace,"SF Mono",Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
pre{max-height:240px;margin:8px 0 2px;padding:12px 14px;overflow:auto;border-radius:14px;background:var(--wash)}
.id{margin:14px 4px 0;background:none;box-shadow:none}.id>div{padding:0}
.id dt,.id code{color:var(--muted);font-size:12px;line-height:16px}
.actions{position:sticky;bottom:0;z-index:2;display:grid;grid-template-columns:1fr 1.7fr;gap:10px;margin:auto -16px 0;padding:18px 16px calc(12px + env(safe-area-inset-bottom));background:linear-gradient(transparent,var(--bg) 16px)}
form{margin:0}
button,.open{display:flex;align-items:center;justify-content:center;gap:9px;width:100%;min-height:64px;padding:8px 18px;border:0;border-radius:99px;background:var(--card);color:var(--fg);box-shadow:var(--lift);font:650 18px/24px system-ui,-apple-system,sans-serif;text-decoration:none;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
button svg{width:22px;height:22px}
button:active,.open:active{transform:scale(.955)}
.approve{background:#2BD576;color:#06230F;box-shadow:inset 0 1.5px 0 #ffffff9c,inset 0 -3px 6px #00602f40,0 14px 24px -14px #0a7a3e}
.approve:active{background:#1FB863}
.deny{color:var(--danger)}
.note{margin:6px 4px 0;font-size:14px;line-height:20px;text-align:center}
.note a{color:var(--fg);font-weight:600}
:focus-visible{outline:3px solid var(--fg);outline-offset:3px}
.done{justify-content:center;text-align:center}.done .brand{margin-bottom:auto}.done .open{margin-top:auto}
.done .pass{text-align:left;margin-top:28px}
.seal{position:relative;z-index:1;display:grid;place-items:center;width:116px;height:116px;margin:-46px auto 18px}
.mark{width:116px;height:116px;padding:26px;border-radius:50%;color:#052B14;background:radial-gradient(circle at 34% 20%,#A6FFCB,#35E07F 48%,#14B45B);box-shadow:0 0 0 7px var(--bg),inset 0 2px 0 #ffffffa8,inset 0 -6px 12px #00572a66}
.denied .mark{color:#F0F1F3;background:radial-gradient(circle at 34% 20%,#5B626E,#2B3038 55%,#15181D);box-shadow:0 0 0 7px var(--bg),inset 0 2px 0 #ffffff40}
.bits{position:absolute;width:300px;height:300px;overflow:visible}.bits rect{opacity:0}
.done h1{font-size:38px;line-height:44px}.done p[role]{max-width:320px;margin:8px auto 28px}
.vault{display:grid;place-items:center;width:92px;height:92px;margin:0 auto 22px;border-radius:32px;color:#A3A9B4;background:radial-gradient(circle at 50% 20%,#30353E,#101216);box-shadow:inset 0 1px 0 #ffffff40}.vault svg{width:46px;height:46px}
.closed h1{font-size:30px;line-height:36px}
@property --left{syntax:"<integer>";inherits:true;initial-value:0}
@property --m{syntax:"<integer>";inherits:true;initial-value:0}
@property --s{syntax:"<integer>";inherits:true;initial-value:0}
.ring b{--m:calc(var(--left)/60 - .5);--s:calc(var(--left) - 60*var(--m))}
@keyframes count{to{--left:0}}@keyframes drain{to{stroke-dashoffset:1}}
@keyframes hang{from{transform:translateY(-70px) rotate(-5deg);opacity:0}}
@keyframes blink{50%{opacity:.35}}
@keyframes cut{from{clip-path:inset(-4px 100% -4px 0)}to{clip-path:inset(-4px)}}
@keyframes rise{from{transform:translateY(16px);opacity:0}}
@keyframes stamp{from{transform:scale(2) rotate(-18deg);opacity:0}}
@keyframes draw{from{stroke-dashoffset:1}}
@keyframes thud{35%{transform:translateY(5px) scale(.975)}}
@keyframes burst{0%{transform:translateY(26px);opacity:0}25%{opacity:1}100%{transform:translateY(var(--far,-46px)) scaleY(.4);opacity:0}}
@media(prefers-reduced-motion:reduce){.ring{display:none}}
@media(prefers-reduced-motion:no-preference){
@view-transition{navigation:auto}
.ask .pass{transform-origin:50% -40px;animation:hang .9s var(--spring) both}
.ask .key path{animation:cut .8s var(--ease) .35s both}
.led::before{animation:blink 1.4s ease-in-out infinite}
.question,.ask dl,.actions{animation:rise .55s var(--ease) .12s both}.ask dl{animation-delay:.18s}
button,.open{transition:transform .45s var(--spring)}
.done .led::before{animation:none}
.done .pass{animation:thud .5s var(--ease) .12s}
.mark{animation:stamp .65s var(--spring) both}.approved .mark path{stroke-dasharray:1;animation:draw .35s var(--ease) .24s both}
.bits rect{animation:burst 1.2s var(--ease) .18s both}.bits g:nth-child(2n) rect{--far:-66px;animation-duration:1.4s}.bits g:nth-child(3n) rect{--far:-30px;animation-duration:1s}
.done h1,.done p[role],.done .open{animation:rise .5s var(--ease) .28s both}
}`;

function html(status: number, kind: string, body: string, values = '') {
 const nonce = btoa(crypto.randomUUID());
 return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex, nofollow"><title>Agent Locker</title><style nonce="${nonce}">${css}${values}</style></head><body><main class="${kind}"><p class="brand">${lock}Agent Locker</p>${body}</main></body></html>`,{status,headers:{
  'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow',
  // `no-referrer` would make browsers send `Origin: null` with the form.
  'referrer-policy':'same-origin',
  'content-security-policy':`default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
 }});
}
const open = (label: string) => `<a class="open" href="/approvals">${label}</a>`;
// The same pass the owner sees in the web app: its glaze and its key.
const pass = (a: Asker, state: string) => `<section class="pass"><div class="top"><span class="slot"></span><span class="led">${state}</span></div><p class="name"><bdi>${text(a.name)}</bdi></p>${
 a.task?`<p class="task"><bdi>${text(a.task)}</bdi></p>`:''}<svg class="key" viewBox="0 0 292 68" aria-hidden="true"><path fill-rule="evenodd" d="${keyCut(a.id)}"/></svg></section>`;
const colours = (a: Asker) => {const {base,deep,ink} = glazeFor(a.order); return `--glaze:${base};--deep:${deep};--ink:${ink};`;};

export function noticePage(status: number, title: string, message: string) {
 return html(status,'done closed',`<div class="vault">${lock}</div><h1>${text(title)}</h1><p role="status">${text(message)}</p>${open('Open Agent Locker')}`);
}
/** Shown once, in answer to the tap that decided. Opening the link again shows only a notice. */
export function decisionPage(decision: 'approve' | 'deny', a: Asker) {
 const approved = decision==='approve';
 const bits = Array.from({length:24},(_,i)=>`<g transform="rotate(${i*15})"><rect x="-3.5" y="-70" width="7" height="14" rx="3.5" fill="${glazes[i%glazes.length].base}"/></g>`).join('');
 return html(200,approved?'done approved':'done denied',`${pass(a,approved?'Let in':'Turned away')}<div class="seal">${approved?`<svg class="bits" viewBox="-150 -150 300 300" aria-hidden="true">${bits}</svg>`:''}${icon(approved?tick:bar,'mark')}</div>
<h1>${approved?'Approved':'Denied'}</h1><p role="status">${approved?'Agent Locker is running it now. Check the result in Activity.':'The agent’s request was turned down. Nothing ran.'}</p>${open('Open Agent Locker')}`,
  approved?`:root{${colours(a)}--led:#35E07F}`:':root{--led:#FF5A67}');
}
export function approvalPage(a: Approval) {
 const left = Math.max(0,Math.round((a.expires-Date.now())/1000)), minutes = Math.max(1,Math.round(left/60));
 const fields = a.details.map(({label,value,code,block,note})=>`<div><dt>${text(label)}</dt><dd>${
  value===undefined?'':`<bdi>${text(value)}</bdi>`}${code===undefined?'':`<code>${text(code)}</code>`}${
  block===undefined?'':`<pre tabindex="0">${text(block)}</pre>`}${note?`<small>${text(note)}</small>`:''}</dd></div>`).join('');
 const form = (action: string, name: string, mark: string, label: string) =>
  `<form method="post" action="${text(action)}"><input type="hidden" name="digest" value="${text(a.digest)}"><button class="${name}">${mark}${label}</button></form>`;
 const gone = Math.min(1,Math.max(0,1-left*1000/Math.max(1,a.expires-a.created))).toFixed(4);
 return html(200,'ask',`${pass(a.asker,'Waiting')}
<div class="question"><div><h1>${text(a.title)}</h1><p>Expires in ${minutes} minute${minutes===1?'':'s'}, at ${new Date(a.expires).toISOString().slice(11,16)} UTC</p></div>
<span class="ring" aria-hidden="true"><svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="21"/><circle class="left" cx="24" cy="24" r="21" pathLength="1"/></svg><b></b></span></div>
<dl>${fields}</dl>
<div class="actions">${form(a.deny,'deny','','Deny')}${form(a.approve,'approve',icon(tick),'Approve')}</div>
<p class="note">This link works once. <a href="/approvals">Open the full review</a> to see everything.</p>
<dl class="id"><div><dt>Request digest</dt><dd><code>${text(a.digest)}</code></dd></div></dl>`,
  `:root{${colours(a.asker)}}.ring{--left:${left};animation:count ${left}s linear forwards}.ring .left{stroke-dashoffset:${gone};animation:drain ${left}s linear forwards}`);
}
