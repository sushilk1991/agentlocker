import { verifyAction } from './action-records';
import { consumeLink, linkPath, readLink, signLink, type Link } from './approval-links';
import { approvalPage, decisionPage, noticePage, type Asker, type Detail } from './approval-page';
import { describe } from './describe';
import { decideApproval, dispatchAction } from './approvals';
import { audit, auditDenial } from './audit';
import { rate, ready } from './auth';
import { fileBytes } from './files';
import { bounded, sha, unbase64 } from './security';
import { assert, Context, LockerError, NOW, one, Row } from './types';

const channelNames: Record<string,string> = {webhook:'webhook',telegram:'Telegram',ntfy:'ntfy'};
const size = (length: number) => length<1024 ? `${length} bytes` : length<1048576 ? `${(length/1024).toFixed(1)} KB` : `${(length/1048576).toFixed(1)} MB`;
const previewLimit = 4000;
function preview(label: string, data: Uint8Array): Detail {
 let text: string;
 try {text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);} catch {return {label,value:'Binary content. Open the full review to inspect it.'};}
 const characters = [...text];
 if (characters.length<=previewLimit) return {label,block:text};
 return {label,block:characters.slice(0,previewLimit).join(''),note:`Showing ${previewLimit.toLocaleString('en')} of ${characters.length.toLocaleString('en')} characters. Open the full review to read the rest.`};
}
async function details(c: Context, a: Row, input: any): Promise<Detail[]> {
 if (a.operation==='proxy.request') {
  const {method,url,headers,body_base64} = input.request, body = unbase64(body_base64);
  return [{label:'Request',code:`${method} ${url}`},{label:'Key',value:input.secret},
   ...(Object.keys(headers).length ? [{label:'Headers',code:Object.entries(headers).map(([name,value])=>`${name}: ${value}`).join('\n')}] : []),
   ...(body.length ? [preview(`Body · ${size(body.length)}`,body)] : [{label:'Body',value:'Empty'}])];
 }
 if (a.operation==='secrets.list') return [{label:'Shares',value:'Key names and allowed hosts. Never key values.'}];
 const fields: Detail[] = [{label:a.operation==='files.list'?'Folder':'File',code:a.target}];
 if (a.operation==='files.list') {
  const {q,filters} = input.parameters ?? {};
  if (q!==undefined) fields.push({label:'Search',code:q});
  const used = Object.entries(filters ?? {}).filter(([,value])=>value!==undefined);
  if (used.length) fields.push({label:'Filters',code:used.map(([name,value])=>`${name}: ${value}`).join('\n')});
  return fields;
 }
 const previous = input.previous_length ?? (a.operation==='file.read' ? input.length : undefined);
 if (previous!==undefined) fields.push({label:a.operation==='file.write'?'Now':'Size',value:size(previous)});
 if (a.operation==='file.write') {
  fields.push({label:a.target_revision?'New version':'Size',value:`${size(input.length)} · ${input.media_type}`});
  fields.push(input.length<=262144 ? preview('New content',(await fileBytes(c,input.revision)).data) : {label:'New content',value:'Too large to show here. Open the full review.'});
 }
 return fields;
}

const closed: Record<string,[string,string]> = {
 approved:['Already approved','This request was decided earlier. Nothing changed just now.'],
 denied:['Already denied','This request was decided earlier. Nothing changed just now.'],
 expired:['This request expired','Nothing ran. The agent can ask again.'],
 invalidated:['This request is no longer valid','The file, key or access changed after the agent asked. Nothing ran.'],
 link_revoked:['This link was turned off','Notification settings changed after it was sent. Open Agent Locker to decide.'],
 link_expired:['This link expired','Nothing ran. The agent can ask again.'],
 invalid_link:['This link doesn’t work','It may be incomplete. Open Agent Locker to see waiting requests.'],
 rate_limited:['Too many tries','Wait a minute, then open the link again.'],
 maintenance:['Agent Locker is paused','Turn off maintenance mode in Settings to decide requests.'],
 digest_conflict:['This page is out of date','Open the link again and check the request.'],
 invalid_origin:['This page can’t send decisions','Open the link in your browser and try again.'],
 method_not_allowed:['Nothing changed','Open the link, then choose Approve or Deny.'],
};
function notice(status: number, code: string) {
 const [title,text] = closed[code] ?? ['Agent Locker couldn’t load this','Nothing was approved. Try again in a minute.'];
 return noticePage(status,title,text);
}

// GET and HEAD only read. The one row they add is the append-only audit entry
// for showing a request. Only a POST with an approve or deny token can decide.
export async function handleApprovalLink(c: Context, request: Request): Promise<Response> {
 const url = new URL(request.url), posting = request.method==='POST';
 let target = '/', signed = false;
 try {
  assert(['GET','HEAD','POST'].includes(request.method),'method_not_allowed',405);
  const origin = request.headers.get('origin');
  assert(url.origin===c.env.PUBLIC_ORIGIN && (origin===null || origin===c.env.PUBLIC_ORIGIN),'invalid_origin',403);
  assert(!url.search,'invalid_link',404);
  const link = await readLink(c.env,url.pathname.slice(linkPath.length)); signed = true;
  await ready(c);
  const hash = await sha(link.nonce);
  const a = await one(c,`SELECT a.*,p.state,l.channel,l.revoked_at,l.expires_at<=${NOW} AS link_expired,g.name AS agent_name,t.label AS token_label,
   (SELECT COUNT(*) FROM agents o WHERE (o.created_at,o.id)<(g.created_at,g.id)) AS agent_order
   FROM approval_links l JOIN approvals p ON p.id=l.approval_id JOIN actions a ON a.id=p.action_id
   LEFT JOIN agents g ON g.id=a.agent_id LEFT JOIN agent_tokens t ON t.id=a.token_id
   WHERE l.nonce_hash=? AND l.approval_id=? AND l.expires_at=?`,hash,link.approval,link.expires);
  assert(a,'invalid_link',404); target = a.target;
  await rate(c,['link:'+hash,posting?'link.decision':'link.review',posting?10:60]);
  c.actor = {kind:'owner',name:`Owner (${channelNames[a.channel]} link)`};
  if (a.state!=='pending') {
   if (posting) await auditDenial(c,'approval.link',target,new LockerError('link_closed',409));
   return notice(posting?409:410,a.state);
  }
  assert(!a.revoked_at,'link_revoked',410); assert(!a.link_expired,'expired',410);
  const asker = {id:a.agent_id as string,name:a.agent_name ?? 'Agent',task:a.token_label ?? '',order:a.agent_order as number};
  if (posting) return await decide(c,request,link,hash,target,asker);
  const {input} = await verifyAction(c,a);
  const page = {title:describe(a,input).title,asker,details:await details(c,a,input),
   created:a.created_at as number,expires:a.expires_at as number,digest:a.digest as string,
   approve:linkPath+await signLink(c.env,{...link,action:'approve'}),deny:linkPath+await signLink(c.env,{...link,action:'deny'})};
  await audit(c,'approval.review',a.target,'allow','read',{actionId:a.id,approvalId:link.approval,metadata:{digest:a.digest,channel:a.channel}});
  return approvalPage(page);
 } catch (error) {
  const failure = error instanceof LockerError ? error : new LockerError('storage_unavailable',503);
  // A view that fails releases nothing, so it writes nothing. Neither does a
  // forged link: anyone can send one, and audit rows are permanent.
  if (posting && signed) await auditDenial(c,'approval.link',target,failure).catch(()=>{});
  // These come from the checks shared with execution. The next owner read or
  // cron sweep records the invalidation; a page view must not.
  const stale = ['revision_conflict','policy_changed','secret_changed','credential_revoked','agent_disabled','access_denied','feature_disabled','not_found_or_not_allowed'];
  return notice(failure.status,stale.includes(failure.code)?'invalidated':failure.code);
 }
}
async function decide(c: Context, request: Request, link: Link, hash: string, target: string, asker: Asker) {
 assert(link.action!=='review','method_not_allowed',405);
 assert(request.headers.get('content-type')?.split(';')[0]==='application/x-www-form-urlencoded','invalid_content_type');
 const form = new URLSearchParams(new TextDecoder().decode(await bounded(request.body,1024)));
 assert([...form.keys()].join()==='digest','invalid_input');
 try {
  const result = await decideApproval(c,link.approval,form.get('digest')!,link.action,'',undefined,consumeLink(c,link,hash));
  if (result.status!=='ready') return decisionPage('deny',asker);
  dispatchAction(c,result.id);
  return decisionPage('approve',asker);
 } catch (error) {
  // A second tap or an old link lands here. Show what already happened.
  const state = await one(c,'SELECT state FROM approvals WHERE id=?',link.approval);
  if (!state || state.state==='pending') throw error;
  await auditDenial(c,'approval.link',target,new LockerError('link_closed',409));
  return notice(409,state.state);
 }
}
