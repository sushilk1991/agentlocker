import { grantSummary } from './access';
import { all, assert, Context, Identity, LockerError, NOW, one, Row, settings, statement } from './types';
import { equalToken, matches, sha } from './security';
import { audit } from './audit';
export async function authenticate(c: Context,request: Request,owner: boolean): Promise<Identity> {
 assert(new URL(request.url).origin===c.env.PUBLIC_ORIGIN,'invalid_origin',403);
 const origin=request.headers.get('origin');
 assert(origin===null||origin===c.env.PUBLIC_ORIGIN,'invalid_origin',403);
 const auth=request.headers.get('authorization')||'';assert(/^Bearer [^\s]+$/i.test(auth),'unauthorized',401);
 const token=auth.slice(7);
 if(owner){assert(c.env.OWNER_TOKEN?.length>=43,'not_configured',503);assert(!token.startsWith('al_')&&await equalToken(token,c.env.OWNER_TOKEN),'unauthorized',401);return {kind:'owner',name:'Owner'};}
 assert(/^al_[0-9a-f]{64}$/.test(token),'unauthorized',401);
 const row=await one(c,`SELECT t.id,t.agent_id,t.expires_at,a.name,a.status FROM agent_tokens t JOIN agents a ON a.id=t.agent_id WHERE t.token_hash=? AND t.revoked_at IS NULL AND t.expires_at>${NOW} AND a.status!='revoked'`,await sha(token));
 assert(row,'unauthorized',401);
 const identity: Identity={kind:'agent',agentId:row.agent_id,tokenId:row.id,name:row.name,expiresAt:row.expires_at};
 if(row.status==='disabled')throw new LockerError('agent_disabled',403,'Agent is off.',undefined,identity);
 return identity;
}
export type RateLimit = [identity: string, cls: string, max: number];
// One round trip for all limits. A limit that is already exceeded stops the ones
// after it from counting, so one busy token cannot use up its agent's allowance.
export async function rate(c: Context,...limits: RateLimit[]) {
 const bucket=`CAST(${NOW}/60000 AS INTEGER)`;
 const counts=await c.env.DB.batch<{count:number}>(limits.map(([identity,cls],i)=>statement(c,`INSERT INTO rate_windows(identity,class,bucket,count,expires_at)
  SELECT ?,?,${bucket},1,${NOW}+120000 WHERE NOT EXISTS(SELECT 1 FROM json_each(?) l JOIN rate_windows w ON w.identity=json_extract(l.value,'$[0]')
   AND w.class=json_extract(l.value,'$[1]') AND w.bucket=${bucket} AND w.count>json_extract(l.value,'$[2]'))
  ON CONFLICT(identity,class,bucket) DO UPDATE SET count=count+1 RETURNING count`,identity,cls,JSON.stringify(limits.slice(0,i)))));
 assert(counts.every(({results:[row]},i)=>row&&row.count<=limits[i][2]),'rate_limited',429);
}
export const requestLimits = ({actor}: Context): RateLimit[] => [[`token:${actor.tokenId}`,'file',120],[`agent:${actor.agentId}`,'file',240]];
export const mutationLimit = ({actor}: Context): RateLimit => [`agent:${actor.agentId}`,'mutation',20];
export async function grants(c: Context) {
 await active(c);
 return {...await grantSummary(c),
 secrets:await all(c,`SELECT s.id,s.name,g.read,g.expires_at FROM secret_grants g JOIN secrets s ON s.id=g.secret_id WHERE (SELECT keys_enabled FROM settings WHERE id=1)=1 AND g.agent_id=? AND s.enabled=1 AND (g.expires_at IS NULL OR g.expires_at>${NOW})`,c.actor.agentId)};
}
export async function identity(c: Context) {
 assert(c.actor.kind==='agent','forbidden',403);
 const effective=await grants(c);
 await audit(c,'identity.read','/','allow','read');
 return {agent:{id:c.actor.agentId,name:c.actor.name},token:{id:c.actor.tokenId,expires_at:c.actor.expiresAt},grants:effective,notice:'Some paths inside may be blocked.'};
}
export async function requireKeys(c: Context) {
 assert((await settings(c)).keys_enabled,'feature_disabled',404);
}
export async function requireSecret(c: Context,name: string) {
 const agent=c.actor.kind!=='owner';
 const [config,found,credential]=await c.env.DB.batch<Row>([
  statement(c,'SELECT keys_enabled FROM settings WHERE id=1'),
  statement(c,`SELECT * FROM secrets s WHERE name=? AND enabled=1 ${agent?`AND EXISTS(SELECT 1 FROM secret_grants g WHERE g.secret_id=s.id AND g.agent_id=? AND (g.expires_at IS NULL OR g.expires_at>${NOW}))`:''}`,name,...(agent?[c.actor.agentId]:[])),
  ...(agent?[activeStatement(c)]:[]),
 ]);
 if(agent)assertActive(credential.results[0]);
 assert(config.results[0],'not_configured',503);assert(config.results[0].keys_enabled,'feature_disabled',404);
 const secret=found.results[0];assert(secret,'not_found_or_not_allowed',404);return secret;
}
export const reviewRules = (c: Context,...operations: string[]) =>
 statement(c,'SELECT prefix FROM approval_rules WHERE secret_id IS NULL AND operation IN (SELECT value FROM json_each(?))',JSON.stringify(operations));
export const reviewCovers = (rules: Row[],target: string) => rules.some(r=>!r.prefix||matches(r.prefix,target));
export function activeStatement(c: Context) {
 assert(c.actor.kind==='agent'&&c.actor.agentId&&c.actor.tokenId,'unauthorized',401);
 return statement(c,`SELECT a.status FROM agent_tokens t JOIN agents a ON a.id=t.agent_id WHERE t.id=? AND t.agent_id=? AND t.revoked_at IS NULL AND t.expires_at>${NOW} AND a.status!='revoked'`,c.actor.tokenId,c.actor.agentId);
}
export function assertActive(credential: Row|null|undefined) {
 assert(credential,'credential_revoked',403);assert(credential.status==='enabled','agent_disabled',403);
}
export async function active(c: Context) {
 if(c.actor.kind!=='owner')assertActive(await activeStatement(c).first<Row>());
}
export function bump(c: Context) {return statement(c,`UPDATE settings SET config_version=config_version+1,updated_at=${NOW} WHERE id=1`);}
export function requireOwner(c: Context) {assert(c.actor.kind==='owner','forbidden',403);}
const SCHEMA = 8;
export async function checkSchema(c: Context) {
 let version: Row|null;
 try {version=await one(c,'SELECT version FROM schema_version');} catch {assert(false,'schema_unavailable',503);}
 assert(version?.version===SCHEMA,'schema_unavailable',503);
}
// Schema and settings in one read. Every request except sign-in and setup starts here.
export async function installed(c: Context) {
 let s: Row|null;
 try {s=await one(c,'SELECT v.version AS schema_version,s.* FROM schema_version v LEFT JOIN settings s ON s.id=1');} catch {assert(false,'schema_unavailable',503);}
 assert(s?.schema_version===SCHEMA,'schema_unavailable',503);assert(s.id,'not_configured',503);
 assert(s.setup_complete,'setup_required',503);return s;
}
export async function ready(c: Context) {const s=await installed(c);assert(!s.maintenance,'maintenance',503);return s;}
