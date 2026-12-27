import { bump, requireOwner } from './auth';
import { invalidateStatements } from './agents';
import { z } from 'zod';
import { changeConfig } from './owner-config';
import { audit, auditStatement } from './audit';
import { path } from './security';
import { all, assert, Context, LockerError, NOW, one, opaqueId, Row, statement } from './types';

export type Permission = 'read' | 'write' | 'delete';
export type Bits = Record<Permission, boolean>;
export type FolderPath = '/' | `/${string}/`;
export type FilePath = `/${string}`;
export type Resource = FolderPath | FilePath;
export type DeniedBy = 'credential_revoked' | 'agent_disabled' | 'locked' | 'blocked' | 'no_grant';
export type Decision = {ok:true} | {ok:false; deniedBy:DeniedBy};
export interface Access {tokenOk:boolean; agentOn:boolean; locked:boolean; blocked:boolean; allow:Bits}
export type AccessRule = {
 id:string; resource:Resource; source:'owner'|'migrated'; version:number; createdAt:number;
} & (
 | {effect:'allow'; agentId:string; expiresAt:number|null} & Bits
 | {effect:'deny'; agentId:string|null; expiresAt:null; read:false; write:false; delete:false}
);

export function verdict(a: Access, perm: Permission): Decision {
 if (!a.tokenOk) return {ok:false,deniedBy:'credential_revoked'};
 if (!a.agentOn) return {ok:false,deniedBy:'agent_disabled'};
 if (a.locked) return {ok:false,deniedBy:'locked'};
 if (a.blocked) return {ok:false,deniedBy:'blocked'};
 return a.allow[perm] ? {ok:true} : {ok:false,deniedBy:'no_grant'};
}

export type SqlExpr = 'q.agent' | 'q.path' | 'a.agent_id' | 'a.target' | 'f.path' | 'p.prefix' | 'g.resource';
// Resources are canonical. The slash on folder rules is part of the comparison.
// SQLite must count both lengths (JS counts UTF-16 units instead).
function covers(rule: string, target: string) {
 return `(${rule}=${target} OR (substr(${rule},-1)='/' AND substr(${target},1,length(${rule}))=${rule}))`;
}
function allowed(perm: Permission, agent: SqlExpr, target: SqlExpr, list=false) {
 assert(['read','write','delete'].includes(perm),'invalid_permission');
 return `EXISTS(SELECT 1 FROM access_rules r WHERE r.agent_id=${agent} AND r.effect='allow' AND r."${perm}"=1
  AND (r.expires_at IS NULL OR r.expires_at>${NOW}) AND (${covers('r.resource',target)}
  ${list ? `OR substr(r.resource,1,length(${target}))=${target}` : ''}))`;
}
function denied(agent: SqlExpr | null, target: SqlExpr) {
 return `EXISTS(SELECT 1 FROM access_rules d WHERE d.agent_id ${agent ? '='+agent : 'IS NULL'}
  AND d.effect='deny' AND ${covers('d.resource',target)})`;
}
function unblocked(agent: SqlExpr, target: SqlExpr) {
 return `(NOT ${denied(null,target)} AND NOT ${denied(agent,target)})`;
}
export function accessPredicate(perm: Permission, agent: SqlExpr, target: SqlExpr) {
 return `(${allowed(perm,agent,target)} AND ${unblocked(agent,target)})`;
}
export function listPredicate(agent: SqlExpr, target: SqlExpr) {
 return `(${allowed('read',agent,target,true)} AND ${unblocked(agent,target)})`;
}

export function decisionStatement(c: Context, target: string, list=false) {
 path(target,list || target?.endsWith('/'));
 assert(c.actor.kind==='agent' && c.actor.agentId && c.actor.tokenId,'unauthorized',401);
 return statement(c,`WITH q(agent,token,path) AS (SELECT ?,?,?)
  SELECT EXISTS(SELECT 1 FROM agent_tokens t WHERE t.id=q.token AND t.agent_id=q.agent
   AND t.revoked_at IS NULL AND t.expires_at>${NOW}) AS token_ok,
   COALESCE((SELECT status='enabled' FROM agents WHERE id=q.agent),0) AS agent_on,
   ${denied(null,'q.path')} AS locked, ${denied('q.agent','q.path')} AS blocked,
   ${allowed('read','q.agent','q.path',list)} AS can_read,
   ${allowed('write','q.agent','q.path')} AS can_write,
   ${allowed('delete','q.agent','q.path')} AS can_delete FROM q`,
 c.actor.agentId,c.actor.tokenId,target);
}
export function unpackAccess(row: Record<string,number>): Access {
 return {tokenOk:!!row.token_ok,agentOn:!!row.agent_on,locked:!!row.locked,blocked:!!row.blocked,
  allow:{read:!!row.can_read,write:!!row.can_write,delete:!!row.can_delete}};
}
export async function decide(c: Context, target: string, list=false) {
 const row=await decisionStatement(c,target,list).first<Record<string,number>>();
 assert(row,'storage_unavailable',503);
 return unpackAccess(row);
}

function enforce(decision: Decision) {
 if (decision.ok) return;
 const reason=decision.deniedBy;
 if (reason==='credential_revoked' || reason==='agent_disabled') throw new LockerError(reason,403);
 throw new LockerError('access_denied',403,'This path is not shared with this agent. Ask the owner to share it.',reason);
}
export async function authorize(c: Context, perm: Permission, target: string) {
 await authorizeWith(c,perm,target,[]);
}
export async function authorizeList(c: Context, prefix: string) {
 await authorizeWith(c,'list',prefix,[]);
}
// Send reads that depend on a permission with the check itself, in one round
// trip. A denial throws before the caller can see any of their rows.
export async function authorizeWith(c: Context, perm: Permission | 'list', target: string, reads: D1PreparedStatement[]): Promise<Row[][]> {
 const list=perm==='list';
 path(target,list || target?.endsWith('/'));
 const owner=c.actor.kind==='owner', statements=owner ? reads : [decisionStatement(c,target,list),...reads];
 if (!statements.length) return [];
 const rows=(await c.env.DB.batch<Row>(statements)).map(r=>r.results);
 if (owner) return rows;
 const [decision]=rows.shift()!;
 assert(decision,'storage_unavailable',503);
 enforce(verdict(unpackAccess(decision),list?'read':perm));
 return rows;
}

// A parent listing must respect review on any readable child folder.
export function listReviewStatement(c: Context, prefix: string) {
 return statement(c,`WITH q(agent,path) AS (SELECT ?,?)
  SELECT 1 FROM approval_rules p,q WHERE p.operation='files.list'
   AND (p.prefix IS NULL OR ${covers('p.prefix','q.path')}
    OR (${covers('q.path','p.prefix')} AND ${listPredicate('q.agent','p.prefix')})) LIMIT 1`,c.actor.agentId,prefix);
}
export async function visibleGrants(c: Context) {
 const rows=await all(c,`WITH q(agent) AS (SELECT ?)
  SELECT g.resource,g.read,g.write,g."delete",g.expires_at FROM access_rules g,q
  WHERE g.agent_id=q.agent AND g.effect='allow' AND (g.expires_at IS NULL OR g.expires_at>${NOW})
   AND ${unblocked('q.agent','g.resource')} ORDER BY g.resource`,c.actor.agentId);
 return rows.map(g=>({resource:g.resource as Resource,read:!!g.read,write:!!g.write,delete:!!g.delete,expiresAt:g.expires_at as number|null}));
}
export async function grantSummary(c: Context) {
 const rows=await visibleGrants(c);
 const bits=(r:typeof rows[number])=>({read:+r.read,write:+r.write,delete:+r.delete,expires_at:r.expiresAt});
 return {folders:rows.filter(r=>r.resource.endsWith('/')).map(r=>({prefix:r.resource,...bits(r)})),
  files:rows.filter(r=>!r.resource.endsWith('/')).map(r=>({path:r.resource,...bits(r)}))};
}
export const ownerFileFlags = `,(SELECT name FROM agents WHERE id=r.agent_id) AS agent_name,
 EXISTS(SELECT 1 FROM access_rules x WHERE x.agent_id IS NULL AND x.resource=f.path) AS locked,
 EXISTS(SELECT 1 FROM access_rules x WHERE x.agent_id IS NOT NULL AND x.resource=f.path) AS shared`;

export async function folderGrants(c: Context, agentId: string) {
 requireOwner(c);
 return all(c,`SELECT resource AS prefix,read,write,"delete",expires_at FROM access_rules
  WHERE agent_id=? AND effect='allow' AND substr(resource,-1)='/' ORDER BY resource`,agentId);
}
export interface FolderGrant {prefix: string; read: boolean; write: boolean; delete: boolean; expires_at?: number | null}
export interface SecretGrant {secret_id: string; read: true; expires_at?: number | null}

export async function replaceGrants(c: Context, agentId: string, expectedVersion: number, folders: FolderGrant[], secrets: SecretGrant[]) {
 requireOwner(c);
 const a = await one(c,`SELECT status,(SELECT COUNT(*) FROM access_rules WHERE agent_id=agents.id
  AND (effect='deny' OR substr(resource,-1)!='/')) AS preserved FROM agents WHERE id=?`,agentId);
 assert(a,'not_found',404);
 assert(a.status !== 'revoked', 'agent_revoked', 409);
 assert(Number.isSafeInteger(expectedVersion) && expectedVersion >= 1, 'invalid_version');
 assert(Array.isArray(folders) && Array.isArray(secrets) && folders.length <= 100 && secrets.length <= 100, 'invalid_grants');
 const seen = new Set<string>();
 const expiry = (value: unknown) => assert(value == null || (Number.isSafeInteger(value) && Number(value) > 0), 'invalid_grant_expiry');
 for (const g of folders) {
  assert(g && typeof g === 'object', 'invalid_grant');
  path(g.prefix, true);
  assert(['read','write','delete'].every(k => typeof g[k as keyof FolderGrant] === 'boolean'), 'invalid_grant');
  expiry(g.expires_at);
  assert(!seen.has(g.prefix), 'duplicate_grant'); seen.add(g.prefix);
 }
 assert(a.preserved+folders.filter(g=>g.read||g.write||g.delete).length<=1000,'rule_limit',409);
 seen.clear();
 for (const g of secrets) {
  assert(g && typeof g.secret_id === 'string' && g.read === true, 'invalid_grant');
  expiry(g.expires_at);
  assert(!seen.has(g.secret_id), 'duplicate_grant'); seen.add(g.secret_id);
 }
 try {
  await c.env.DB.batch([
   // agent_version_step aborts the whole batch for a stale expected version.
   statement(c, 'UPDATE agents SET version=? WHERE id=?', expectedVersion + 1, agentId),
   statement(c, "DELETE FROM access_rules WHERE agent_id=? AND effect='allow' AND substr(resource,-1)='/'", agentId),
   statement(c, 'DELETE FROM secret_grants WHERE agent_id=?', agentId),
   ...folders.filter(g=>g.read||g.write||g.delete).map(g => statement(c, `INSERT INTO access_rules(id,agent_id,resource,effect,read,write,"delete",expires_at,version,created_at) VALUES(?,?,?,'allow',?,?,?,?,?,${NOW})`, opaqueId(), agentId, g.prefix, +g.read, +g.write, +g.delete, g.expires_at, expectedVersion + 1)),
   ...secrets.map(g => statement(c, `INSERT INTO secret_grants(id,agent_id,secret_id,read,expires_at,version,created_at) VALUES(?,?,?,1,?,?,${NOW})`, opaqueId(), agentId, g.secret_id, g.expires_at, expectedVersion + 1)),
   bump(c),
   // Config version is conservative: all work checked against an older policy is stale.
   ...invalidateStatements(c, 'config_version!=(SELECT config_version FROM settings WHERE id=1)', [], 'policy_changed'),
   auditStatement(c, 'grants.replace', agentId, 'allow', 'updated', {metadata: {version: expectedVersion + 1}}),
  ]);
 } catch (error) {
  if (String(error).includes('UNIQUE constraint failed: access_rules')) throw new LockerError('blocked_resource',409);
  if (String(error).includes('version_conflict')) throw new LockerError('version_conflict', 409);
  throw error;
 }
 return {version: expectedVersion + 1};
}

const agentId = z.string().min(1).max(100);
const bitChoice = z.object({agentId, level:z.enum(['read','edit']), expiresAt:z.number().int().safe().positive().nullable().optional()}).strict();
const otherChoice = z.object({agentId, level:z.enum(['none','blocked'])}).strict();
const requestSchema = z.object({
 expectedVersion:z.number().int().safe().positive(), resource:z.string(),
 changes:z.array(z.union([bitChoice,otherChoice])).min(1).max(100).optional(),
 locked:z.boolean().optional(), askBeforeDestructive:z.boolean().optional(),
}).strict();
export type ShareRequest = z.infer<typeof requestSchema>;
export type ShareChange = NonNullable<ShareRequest['changes']>[number];
export type ShareLevel = ShareChange['level'];
export interface ShareRow {
 agentId:string; name:string; status:'enabled'|'disabled'; level:ShareLevel|'custom';
 bits:Bits; expiresAt:number|null; effective:Bits; inherited:Bits;
 via:Array<{resource:Resource; effect:'allow'|'deny'; lock?:true}>;
}
export interface ShareState {
 version:number; resource:Resource; kind:'file'|'folder'; locked:boolean;
 askBefore:{on:boolean; inheritedFrom:FolderPath|null}; agents:ShareRow[];
}
function canonicalResource(input: unknown) {
 assert(typeof input==='string','invalid_path');
 return path(input,input.endsWith('/')) as Resource;
}
const bits = (r?: Row):Bits=>({read:!!r?.read,write:!!r?.write,delete:!!r?.delete});
function level(r?: Row):ShareRow['level'] {
 if (!r) return 'none';
 if (r.effect==='deny') return 'blocked';
 if (r.read && r.write && r.delete) return 'edit';
 if (r.read && !r.write && !r.delete) return 'read';
 return 'custom';
}
export async function agentRules(c: Context, id: string) {
 requireOwner(c);
 assert(agentId.safeParse(id).success,'invalid_agent');
 assert(await one(c,'SELECT 1 FROM agents WHERE id=?',id),'not_found',404);
 const rows=await all(c,'SELECT * FROM access_rules WHERE agent_id=? ORDER BY resource',id);
 const rules=rows.map((r):AccessRule=>{
  const common={id:r.id,resource:r.resource,agentId:id,source:r.source,version:r.version,createdAt:r.created_at};
  return r.effect==='deny' ? {...common,effect:'deny',read:false,write:false,delete:false,expiresAt:null}
   : {...common,effect:'allow',...bits(r),expiresAt:r.expires_at};
 });
 await audit(c,'access.agent',id,'allow','read');
 return {rules};
}

export async function shareState(c: Context, input: unknown):Promise<ShareState> {
 requireOwner(c);
 const resource=canonicalResource(input),folder=resource.endsWith('/');
 // Snapshot the version, every row, and policy in one batch. Never issue a query per agent.
 const [config,people,matching,asking]=await c.env.DB.batch<Row>([
  statement(c,'SELECT config_version FROM settings WHERE id=1'),
  statement(c,"SELECT id,name,status FROM agents WHERE status!='revoked' ORDER BY name,id"),
  statement(c,`WITH q(path) AS (SELECT ?) SELECT r.*, (expires_at IS NULL OR expires_at>${NOW}) AS live
   FROM access_rules r,q WHERE ${covers('r.resource','q.path')} ORDER BY length(resource),resource`,resource),
  statement(c,`WITH q(path) AS (SELECT ?) SELECT COALESCE(p.prefix,'/') AS prefix FROM approval_rules p,q
   WHERE p.operation IN ('file.delete','file.replace') AND (p.prefix IS NULL OR ${covers('p.prefix','q.path')})
   ORDER BY length(p.prefix) DESC`,resource),
 ]);
 const parent=asking.results.find(r=>r.prefix!==resource);
 const byAgent=new Map<string|null,Row[]>();
 for (const rule of matching.results) {
  if (!byAgent.has(rule.agent_id)) byAgent.set(rule.agent_id,[]);
  byAgent.get(rule.agent_id)!.push(rule);
 }
 const locks=byAgent.get(null)??[],locked=locks.length>0;
 const agents=people.results.map((a):ShareRow=>{
  const rules=byAgent.get(a.id)??[],explicit=rules.find(r=>r.resource===resource);
  const live=rules.filter(r=>r.live);
  const allow=bits(),inherited=bits();
  for (const r of live) if (r.effect==='allow') {
   for (const perm of ['read','write','delete'] as const) if (r[perm]) {
    allow[perm]=true;
    if (r!==explicit) inherited[perm]=true;
   }
  }
  // The owner previews the agent, independent of any one task token.
  const pending={tokenOk:true,agentOn:a.status==='enabled',locked,blocked:live.some(r=>r.effect==='deny'),allow};
  const effective={read:verdict(pending,'read').ok,write:verdict(pending,'write').ok,delete:verdict(pending,'delete').ok};
  return {agentId:a.id,name:a.name,status:a.status,level:level(explicit),bits:bits(explicit),expiresAt:explicit?.expires_at??null,
   effective,inherited,via:[...locks,...live].map(r=>({resource:r.resource,effect:r.effect,...(r.agent_id===null?{lock:true as const}:{})}))};
 });
 await audit(c,'access.read',resource,'allow','read');
 return {version:config.results[0].config_version,resource,kind:folder?'folder':'file',locked,agents,
  askBefore:{on:folder&&!!asking.results.length,inheritedFrom:folder?parent?.prefix??null:null}};
}

export async function share(c: Context, input: unknown, key: string) {
 requireOwner(c);
 const parsed=requestSchema.safeParse(input);
 assert(parsed.success,'invalid_share');
 const {expectedVersion,changes=[],locked,askBeforeDestructive}=parsed.data;
 const resource=canonicalResource(parsed.data.resource);
 assert(changes.length || locked!==undefined || askBeforeDestructive!==undefined,'invalid_share');
 assert(resource.endsWith('/') ? locked===undefined : askBeforeDestructive===undefined,'invalid_resource_kind');
 assert(new Set(changes.map(r=>r.agentId)).size===changes.length,'duplicate_agent');
 return changeConfig(c,'access',expectedVersion,parsed.data,key,async version=>{
  const statements:D1PreparedStatement[]=[];
  // The conditional config bump protects these counts against concurrent shares and grant edits.
  if (changes.length) {
   const people=await all(c,`SELECT a.id,a.status,(SELECT count(*) FROM access_rules r WHERE r.agent_id=a.id AND r.resource<>?) AS other
    FROM agents a WHERE a.id IN (SELECT value FROM json_each(?))`,resource,JSON.stringify(changes.map(r=>r.agentId)));
   const agents=new Map(people.map(a=>[a.id,a]));
   for (const change of changes) {
    const {agentId:id,level}=change,a=agents.get(id);
    assert(a,'not_found',404);
    assert(a.status!=='revoked','agent_revoked',409);
    assert(level==='none'||a.other<1000,'rule_limit',409);
    // A stale compatibility editor must never erase a newer share.
    statements.push(statement(c,"UPDATE agents SET version=version+1 WHERE id=? AND status!='revoked'",id),
     statement(c,'DELETE FROM access_rules WHERE agent_id=? AND resource=?',id,resource));
    const expiry='expiresAt' in change ? change.expiresAt??null : null;
    if (level!=='none') statements.push(statement(c,`INSERT INTO access_rules
     (id,agent_id,resource,effect,read,write,"delete",expires_at,version,created_at) VALUES(?,?,?,?,?,?,?,?,?,${NOW})`,
     opaqueId(),id,resource,level==='blocked'?'deny':'allow',+(level!=='blocked'),+(level==='edit'),+(level==='edit'),expiry,version));
    statements.push(auditStatement(c,'access.share',resource,'allow','updated',{metadata:{agent_id:id,level,expires_at:expiry,version}}));
   }
  }
  if (locked!==undefined) {
   if (locked) {
    const count=await one(c,'SELECT count(*) AS n FROM access_rules WHERE agent_id IS NULL AND resource<>?',resource);
    assert(count!.n<5000,'lock_limit',409);
   }
   statements.push(statement(c,'DELETE FROM access_rules WHERE agent_id IS NULL AND resource=?',resource));
   if (locked) statements.push(statement(c,`INSERT INTO access_rules(id,resource,effect,version,created_at) VALUES(?,?,'deny',?,${NOW})`,opaqueId(),resource,version));
   statements.push(auditStatement(c,'access.lock',resource,'allow',locked?'locked':'unlocked',{metadata:{version}}));
  }
  if (askBeforeDestructive!==undefined) {
   statements.push(statement(c,`DELETE FROM approval_rules WHERE operation IN ('file.replace','file.delete') AND COALESCE(prefix,'/')=?`,resource));
   if (askBeforeDestructive) for (const op of ['file.replace','file.delete']) {
    statements.push(statement(c,`INSERT INTO approval_rules VALUES(?,?,?,NULL,?,${NOW})`,opaqueId(),op,resource,version));
   }
   statements.push(auditStatement(c,'policy.update',resource,'allow',askBeforeDestructive?'enabled':'disabled',{metadata:{version}}));
  }
  return statements;
 });
}
