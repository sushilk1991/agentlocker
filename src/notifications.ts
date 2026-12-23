import { actionInput } from './action-input';
import { newLink, revokeLinks } from './approval-links';
import { describe } from './approval-page';
import { audit, auditStatement } from './audit';
import { rate, requireOwner } from './auth';
import { idempotencyKey } from './file-actions';
import { changedOne, storageError } from './file-transaction';
import { bounded, canonical, host, open, seal, visibleText } from './security';
import { all, assert, Context, LockerError, NOW, one, Row, statement } from './types';

// Every destination is a credential: whoever controls it receives links that can
// approve. The API accepts new values and never returns saved ones.
const fields: Record<string,string[]> = {webhook:['url'],telegram:['bot_token','chat_id'],ntfy:['topic']};
export interface ChannelInput {expected_version: number; enabled: boolean; config?: Record<string,string>}

function channelConfig(c: Context, kind: string, input: unknown): Record<string,string> {
 assert(input && typeof input==='object' && !Array.isArray(input) && Object.keys(input).sort().join()===fields[kind].join() &&
  Object.values(input).every(value=>typeof value==='string'),'invalid_notification_config');
 const config = input as Record<string,string>;
 if (kind==='telegram') {
  assert(/^\d{5,20}:[\w-]{30,64}$/.test(config.bot_token),'invalid_bot_token',400,'Enter the full bot token from BotFather.');
  assert(/^-?\d{1,20}$/.test(config.chat_id),'invalid_chat_id',400,'Enter the numeric chat ID. Public @names are not accepted.');
 } else if (kind==='ntfy') {
  // Anyone who knows an ntfy topic can read it, so a short name is an open door.
  assert(/^[\w-]{16,64}$/.test(config.topic),'invalid_topic',400,'Use 16 to 64 letters, numbers, dashes or underscores. The topic works like a password.');
 } else {
  let url: URL|undefined; try {url = new URL(config.url);} catch {/* Reported below without echoing the value. */}
  assert(url && config.url.length<=2048 && /^[\x21-\x7e]+$/.test(config.url) && url.protocol==='https:' && !url.username && !url.password && !url.hash && !url.port,
   'invalid_webhook_url',400,'Enter a public https:// address without a username, port or fragment.');
  host(url.hostname); assert(url.origin!==c.env.PUBLIC_ORIGIN,'invalid_webhook_url',400,'The webhook can’t point back to this locker.');
  return {url:url.href};
 }
 return {...config};
}
export function channelKind(value: string) { assert(Object.hasOwn(fields,value),'not_found',404); return value; }
const metadata = (row: Row) => ({kind:row.kind,enabled:!!row.enabled,version:row.version,updated_at:row.updated_at,last_attempt_at:row.last_attempt_at,last_result:row.last_result});
const columns = 'kind,enabled,version,updated_at,last_attempt_at,last_result';

export async function readNotifications(c: Context) {
 requireOwner(c);
 const channels = (await all(c,`SELECT ${columns} FROM notification_channels ORDER BY kind`)).map(metadata);
 await audit(c,'notifications.read','/','allow','read');
 return {channels};
}
// Channels have their own version. Changing one must not invalidate waiting
// requests, but it does turn off every link already sent through that channel.
export async function saveChannel(c: Context, kind: string, input: ChannelInput, key: string) {
 requireOwner(c); channelKind(kind); idempotencyKey(key);
 const {expected_version:expected,enabled} = input;
 assert(Number.isSafeInteger(expected) && expected>=0,'invalid_version'); assert(typeof enabled==='boolean','invalid_notification_config');
 const old = await one(c,'SELECT version,value_version FROM notification_channels WHERE kind=?',kind);
 assert((old?.version ?? 0)===expected,'version_conflict',409);
 assert(old || input.config!==undefined,'invalid_notification_config');
 const value = (old?.value_version ?? 0)+1;
 const sealed = input.config===undefined ? null : await seal(c.env,'notification.config',kind,value,canonical(channelConfig(c,kind,input.config)));
 const change = !old ? statement(c,`INSERT INTO notification_channels(kind,enabled,encrypted_config,nonce,key_version,created_at,updated_at) VALUES(?,?,?,?,?,${NOW},${NOW})`,kind,+enabled,sealed!.cipher,sealed!.nonce,sealed!.keyVersion)
  : sealed ? statement(c,`UPDATE notification_channels SET enabled=?,encrypted_config=?,nonce=?,key_version=?,value_version=?,version=version+1,updated_at=${NOW},last_attempt_at=NULL,last_result=NULL WHERE kind=? AND version=?`,+enabled,sealed.cipher,sealed.nonce,sealed.keyVersion,value,kind,expected)
  : statement(c,`UPDATE notification_channels SET enabled=?,version=version+1,updated_at=${NOW} WHERE kind=? AND version=?`,+enabled,kind,expected);
 try {
  await c.env.DB.batch([change,...changedOne(c),...(sealed||!enabled?[revokeLinks(c,kind)]:[]),
   auditStatement(c,'notification.save',kind,'allow',old?'updated':'created',{metadata:{channel:kind,version:expected+1}})]);
 } catch (error) {
  if (/file_commit_conflict|UNIQUE constraint/.test(String(error))) throw new LockerError('version_conflict',409);
  storageError(error);
 }
 return metadata((await one(c,`SELECT ${columns} FROM notification_channels WHERE kind=?`,kind))!);
}
export async function removeChannel(c: Context, kind: string, expected: number, key: string) {
 requireOwner(c); channelKind(kind); idempotencyKey(key); assert(Number.isSafeInteger(expected) && expected>=1,'invalid_version');
 try {
  await c.env.DB.batch([statement(c,'DELETE FROM notification_channels WHERE kind=? AND version=?',kind,expected),...changedOne(c),revokeLinks(c,kind),
   auditStatement(c,'notification.remove',kind,'allow','removed',{metadata:{channel:kind}})]);
 } catch (error) {
  if (String(error).includes('file_commit_conflict')) throw new LockerError('version_conflict',409);
  storageError(error);
 }
}

interface Message {title: string; subject?: string; note: string; url: string; data: Record<string,unknown>}
function payload(kind: string, config: Record<string,string>, m: Message): [string,unknown] {
 const lines = [m.title,...(m.subject?[m.subject]:[]),m.note];
 if (kind==='telegram') return [`https://api.telegram.org/bot${config.bot_token}/sendMessage`,{chat_id:config.chat_id,text:lines.join('\n'),
  // A code entity stops Telegram turning an agent's file name into a link.
  ...(m.subject?{entities:[{type:'code',offset:m.title.length+1,length:m.subject.length}]}:{}),
  link_preview_options:{is_disabled:true},reply_markup:{inline_keyboard:[[{text:'Review',url:m.url}]]}}];
 if (kind==='ntfy') return ['https://ntfy.sh/',{topic:config.topic,title:m.title,message:lines.slice(1).join('\n'),click:m.url,actions:[{action:'view',label:'Review',url:m.url}]}];
 return [config.url,{...m.data,text:`${m.title}. Review: ${m.url}`,url:m.url}];
}
// Returns a short code. Upstream text is never stored, because it can echo a token.
async function send(c: Context, channel: Row, message: Message, fetcher: typeof fetch): Promise<string> {
 const config = JSON.parse(await open(c.env,'notification.config',channel.kind,channel.value_version,channel.encrypted_config,channel.nonce,channel.key_version));
 const [url,body] = payload(channel.kind,config,message);
 try {
  const response = await fetcher(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(8000)});
  if (!response.ok) {await response.body?.cancel(); return 'http_'+response.status;}
  if (channel.kind==='telegram') return JSON.parse(new TextDecoder().decode(await bounded(response.body,65536))).ok===true ? 'sent' : 'rejected';
  await response.body?.cancel(); return 'sent';
 } catch (error) {return (error as Error)?.name==='TimeoutError' ? 'timeout' : 'unreachable';}
}
async function record(c: Context, channel: Row, target: string, result: string, ids: {actionId?: string; approvalId?: string} = {}, operation = 'notification.send') {
 await c.env.DB.batch([
  statement(c,`UPDATE notification_channels SET last_attempt_at=${NOW},last_result=? WHERE kind=? AND version=? AND nonce=?`,result,channel.kind,channel.version,channel.nonce),
  auditStatement(c,operation,target,result==='sent'?'allow':'deny',result==='sent'?'sent':'failed',{...ids,reason:result,metadata:{channel:channel.kind}}),
 ]);
}

/** Tell the owner about a new agent request. The web app still lists it if this fails. */
export function notifyApproval(c: Context, approvalId: string) {
 if (c.actor.kind==='agent') c.ctx.waitUntil(deliverApproval(c,approvalId).catch(()=>{}));
}
export async function deliverApproval(c: Context, approvalId: string, fetcher: typeof fetch = fetch) {
 const channels = await all(c,'SELECT * FROM notification_channels WHERE enabled=1'); if (!channels.length) return;
 const a = await one(c,`SELECT a.*,g.name AS agent_name FROM approvals p JOIN actions a ON a.id=p.action_id JOIN agents g ON g.id=a.agent_id WHERE p.id=? AND p.state='pending'`,approvalId);
 if (!a) return;
 const {ask,subject} = describe(a,await actionInput(c,a)), minutes = Math.max(1,Math.round((a.expires_at-Date.now())/60000));
 const system: Context = {...c,actor:{kind:'owner',name:'System'}}, ids = {actionId:a.id as string,approvalId};
 await Promise.all(channels.map(async channel => {
  const link = await newLink(c,approvalId,a.expires_at,{kind:channel.kind,version:channel.version,nonce:channel.nonce});
  // The link and the audit intent exist before anything leaves the Worker.
  await c.env.DB.batch([...link.statements,auditStatement(system,'notification.send',a.target,'allow','intent',{...ids,metadata:{channel:channel.kind}})]);
  const message: Message = {title:`${visibleText(a.agent_name)} asks to ${ask}`,subject:visibleText(subject),note:`Expires in ${minutes} minute${minutes===1?'':'s'}.`,url:link.url,
   data:{type:'approval.requested',approval_id:approvalId,agent:a.agent_name,operation:a.operation,target:subject,expires_at:a.expires_at}};
  await record(system,channel,a.target,await send(c,channel,message,fetcher),ids);
 }).map(work=>work.catch(()=>{})));
}
export async function testChannel(c: Context, kind: string, key: string, fetcher: typeof fetch = fetch) {
 requireOwner(c); channelKind(kind); idempotencyKey(key);
 const channel = await one(c,'SELECT * FROM notification_channels WHERE kind=?',kind); assert(channel,'not_found',404);
 await rate(c,'owner','notification.test',10);
 await audit(c,'notification.test',kind,'allow','intent',{metadata:{channel:kind}});
 const result = await send(c,channel,{title:'Agent Locker test',note:'Requests that need your approval will arrive here.',url:c.env.PUBLIC_ORIGIN+'/approvals',data:{type:'test'}},fetcher);
 await record(c,channel,kind,result,{},'notification.test');
 return {sent:result==='sent',result};
}
