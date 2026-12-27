import { accessPredicate, authorize, authorizeList, listPredicate } from './access';
import { actionInput } from './action-input';
import { active, requireKeys, requireSecret } from './auth';
import { currentStatement, fileBytes } from './files';
import { canonical, proxyInput, sha, unbase64 } from './security';
import { secretHosts } from './secrets';
import { all, assert, Context, NOW, one, Row, statement } from './types';

export function actionSummary(a: Row) {
 return {id:a.id, approval_id:a.approval_id, status:a.status, expires_at:a.expires_at,
  result_revision:a.result_revision, ...(a.result_metadata?{result:JSON.parse(a.result_metadata)}:{}),
  ...(a.error_code?{error_code:a.error_code}:{}), result_available:a.status==='succeeded' && a.result_expires_at>Date.now(),
  ...(a.status==='succeeded' && a.result_expires_at<=Date.now()?{error_code:'result_expired'}:{})};
}
export async function actionActor(c: Context,a: Row): Promise<Context> {
 return {...c,actor:a.agent_id?{kind:'agent',agentId:a.agent_id,tokenId:a.token_id,
  name:(a.agent_name===undefined?await one(c,'SELECT name AS agent_name FROM agents WHERE id=?',a.agent_id):a)?.agent_name??'Agent'}:{kind:'owner',name:'Owner'}};
}
export async function actionAccess(c: Context,a: Row) {
 if(c.actor.kind==='owner')return;
 assert(a.agent_id===c.actor.agentId,'not_found_or_not_allowed',404);
 // Every branch also checks that the credential and agent are still active.
 if(a.operation==='proxy.request') {
  const s=await one(c,'SELECT name FROM secrets WHERE id=?',a.secret_id); assert(s,'not_found_or_not_allowed',404); await requireSecret(c,s.name);
 } else if(a.operation==='secrets.list') {
  await active(c); await requireKeys(c);
  const gs=await all(c,`SELECT secret_id FROM secret_grants WHERE agent_id=? AND (expires_at IS NULL OR expires_at>${NOW})`,c.actor.agentId);
  assert(gs.length,'not_found_or_not_allowed',404);
 } else if(a.operation==='files.list') await authorizeList(c,a.target);
 else await authorize(c,a.operation==='file.delete'?'delete':a.operation==='file.read'?'read':'write',a.target);
}
// Both polling and execution use the same set predicate. Execution also pins the key version.
export const actionScopeSQL = `(
 (a.operation IN ('proxy.request','secrets.list') AND (SELECT keys_enabled FROM settings WHERE id=1)=1
  AND EXISTS(SELECT 1 FROM secret_grants g JOIN secrets s ON s.id=g.secret_id
   WHERE g.agent_id=a.agent_id AND (a.operation='secrets.list' OR s.id=a.secret_id)
    AND s.enabled=1 AND (g.expires_at IS NULL OR g.expires_at>${NOW}))) OR
 (a.operation='files.list' AND ${listPredicate('a.agent_id','a.target')}) OR
 (a.operation='file.read' AND ${accessPredicate('read','a.agent_id','a.target')}) OR
 (a.operation='file.write' AND ${accessPredicate('write','a.agent_id','a.target')}) OR
 (a.operation='file.delete' AND ${accessPredicate('delete','a.agent_id','a.target')}))`;
// Complete input verification is used both for review and immediately before a
// decision/claim. SQL repeats time and authority checks inside each transaction.
export async function verifyAction(c: Context,a: Row) {
 const input=await actionInput(c,a), execution=await actionActor(c,a);
 await actionAccess(execution,a);
 const [{results:[s]},{results:[f]}]=await c.env.DB.batch<Row>([statement(c,'SELECT * FROM settings WHERE id=1'),currentStatement(c,a.target)]);
 assert(s,'not_configured',503); assert(s.config_version===a.config_version,'policy_changed',409);
 assert(s.setup_complete&&!s.maintenance,'maintenance',503);
 if(a.operation==='proxy.request') {
  const secret=await requireSecret(execution,input.secret);
  assert(secret.id===a.secret_id && secret.version===a.secret_version && secret.value_version===input.value_version && secret.injection_header===input.injection_header && secret.scheme===input.scheme,'secret_changed',409);
  const {url,method,headers,body_base64}=input.request;
  const normalized=proxyInput({url,method,headers,body_base64},secret,await secretHosts(c,secret.id),c.env.PUBLIC_ORIGIN);
  normalized.body_hash=await sha(unbase64(normalized.body_base64));
  assert(canonical(normalized)===canonical(input.request),'action_integrity_error',503);
 } else if(a.operation.startsWith('file.')) {
  const expected=a.operation==='file.read'?input.revision:input.expected_revision;
  assert((f?.current_revision_id??null)===expected && expected===a.target_revision,'revision_conflict',409);
  if(input.file_id)assert(f?.id===input.file_id,'revision_conflict',409);
  if(input.previous_hash!==undefined) assert(f?.hash===input.previous_hash && f?.length===input.previous_length,'content_integrity_error',503);
  if(a.operation==='file.read') assert(f?.hash===input.hash && f?.length===input.length,'content_integrity_error',503);
  if(input.revision && a.operation!=='file.read') {
   const content=await fileBytes(c,input.revision),{r}=content;
   assert(r.action_id===a.id && r.hash===input.hash && r.length===input.length && r.media_type===input.media_type,'content_integrity_error',503);
   return {input,execution,content};
  }
 }
 return {input,execution,content:undefined};
}

// a is the actions alias. Changes to grants and host policy bump config_version.
// Expiring grants and credentials also need database-time checks here.
export const authoritySQL = `EXISTS(SELECT 1 FROM settings s WHERE s.id=1 AND s.setup_complete=1 AND s.maintenance=0 AND s.config_version=a.config_version)
 AND (a.agent_id IS NULL OR EXISTS(SELECT 1 FROM agent_tokens t JOIN agents g ON g.id=t.agent_id WHERE t.id=a.token_id AND t.agent_id=a.agent_id AND t.revoked_at IS NULL AND t.expires_at>${NOW} AND g.status='enabled'))
 AND (a.agent_id IS NULL OR ${actionScopeSQL})
 AND (a.operation NOT IN ('secrets.list','proxy.request') OR (SELECT keys_enabled FROM settings WHERE id=1)=1)
 AND (a.operation!='proxy.request' OR EXISTS(SELECT 1 FROM secrets s WHERE s.id=a.secret_id AND s.enabled=1 AND s.version=a.secret_version))
 AND (a.operation NOT LIKE 'file.%' OR EXISTS(SELECT 1 FROM files f WHERE f.path=a.target AND f.current_revision_id IS a.target_revision AND f.deleted_at IS NULL))`;

// Read an action once, with everything needed to judge whether it can still run.
// Finished actions have neither flag.
const unfinished = `a.status IN('pending','ready')`;
const freshness = `CASE WHEN ${unfinished} THEN a.expires_at<=${NOW} END AS expired,CASE WHEN ${unfinished} THEN (${authoritySQL}) END AS valid`;
export const loadAction = (c: Context,condition: 'a.id=?'|'a.id=(SELECT action_id FROM approvals WHERE id=?)',id: string) =>
 one(c,`SELECT a.*,(SELECT name FROM agents WHERE id=a.agent_id) AS agent_name,${freshness} FROM actions a WHERE ${condition}`,id);
export const isStale = (a: Row) => ['pending','ready'].includes(a.status) && (a.expired || !a.valid);
// Waiting only needs to notice a change. The caller then reads and audits the action in full.
export async function actionChanged(c: Context,action: Row) {
 const now=await one(c,`SELECT a.status,${freshness} FROM actions a WHERE a.id=?`,action.id);
 return !now || now.status!==action.status || isStale(now);
}
export const staleActionSQL = `(a.expires_at<=${NOW} OR (${authoritySQL}) IS NOT TRUE)`;
