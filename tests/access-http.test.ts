import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { share, shareState, type ShareLevel } from '../src/access';
import { replaceGrants, setAgentStatus } from '../src/agents';
import { actionResult, executeAction, getAction } from '../src/approvals';
import { submitDelete, submitWrite } from '../src/file-actions';
import { gateFileRead } from '../src/file-read-actions';
import { readFile, revisions } from '../src/files';
import { handleRequest } from '../src/index';
import { callTool, mcpTools } from '../src/mcp-tools';
import { submitProxy } from '../src/proxy';
import { bytes } from '../src/security';
import { type Env, one } from '../src/types';
import { approve, key, requestFor, setupAgent } from './approval-helpers';
import { database } from './helpers';

let f:Awaited<ReturnType<typeof database>>, user:Awaited<ReturnType<typeof setupAgent>>;
beforeEach(async()=>{f=await database();user=await setupAgent(f,false);});
afterEach(async()=>{await f?.runtime.dispose();});
const version=()=>f.db.prepare('SELECT config_version FROM settings').first<number>('config_version') as Promise<number>;
const write=(p:string,text='demo')=>submitWrite(f.context(),p,bytes(text),'text/plain',null,key());
const update=async(resource:string,params:object)=>share(f.context(),{expectedVersion:await version(),resource,...params},key());
const change=(p:string,level:ShareLevel)=>update(p,{changes:[{agentId:user.a.id,level}]});
const http=(route:string, method='GET', body?:unknown, owner=false, id=key(), env:Env=f.env)=>
 handleRequest(new Request(f.env.PUBLIC_ORIGIN+route,{method,headers:{authorization:'Bearer '+(owner?f.env.OWNER_TOKEN:user.t.token),
  'idempotency-key':id,'content-type':'application/json',accept:'application/json, text/event-stream'},
  body:body===undefined?undefined:JSON.stringify(body)}),env,f.context().ctx);
const get=(route:string)=>http('/api/v1/'+route);
const put=(body:unknown,id=key())=>http('/api/v1/owner/access','PUT',body,true,id);
const read=(p:string)=>get('files/content?path='+encodeURIComponent(p));
const events=async(r:Response)=>(await f.db.prepare('SELECT decision,reason_code,agent_id,metadata FROM audit_events WHERE request_id=? ORDER BY id')
 .bind(r.headers.get('x-request-id')).all()).results;

describe('owner sharing',()=>{
 it('authenticates all three owner endpoints and validates strict requests, paths, kinds and expiry',async()=>{
  const agentId=user.a.id;
  for (const route of ['owner/access?resource=/','owner/agents/'+agentId+'/access'])expect((await get(route)).status).toBe(401);
  expect((await http('/api/v1/owner/access','PUT',{})).status).toBe(401);
  const expectedVersion=await version();
  for(const arg of [{},{unknown:true},{locked:true},{changes:[]},{resource:'/x',askBeforeDestructive:false},{resource:'/../',locked:true},
   {changes:[{agentId,level:'blocked',expiresAt:99}]},{changes:[{agentId,level:'none',read:true}]},
   {changes:[{agentId,level:'read'},{agentId,level:'edit'}]},{changes:Array.from({length:101},(_,i)=>({agentId:String(i),level:'none'}))}]) {
   expect((await put({expectedVersion,resource:'/',...arg})).status).toBe(400);
  }
  expect(await version()).toBe(expectedVersion);
 });
 it('distinguishes explicit and inherited access, preserves locks and denies through legacy replacement',async()=>{
  const id=user.a.id, resource='/mine/file', expectedVersion=await version(), retry=key();
  const item={resource,expectedVersion,changes:[{agentId:id,level:'blocked'}]};
  expect((await put(item,retry)).status).toBe(200);
  expect((await put(item,retry)).status).toBe(200);
  expect((await put({...item,resource:'/other'},retry)).status).toBe(409);
  expect((await put(item)).status).toBe(409);
  const data=await (await http('/api/v1/owner/access?resource='+resource,'GET',undefined,true)).json() as any;
  expect(data.agents).toMatchObject([{level:'blocked',effective:{read:false},inherited:{read:true,write:true,delete:true}}]);
  expect((await http('/api/v1/owner/agents/'+id+'/access','GET',undefined,true)).status).toBe(200);
  await expect(replaceGrants(f.context(),id,3,[],[])).rejects.toMatchObject({code:'version_conflict'});
  await change('/mine/private/','blocked');await change('/mine/other','read');await update(resource,{locked:true});
  const agent=await one(f.context(),'SELECT version FROM agents WHERE id=?',id);
  await replaceGrants(f.context(),id,agent!.version,[{prefix:'/',read:true,write:false,delete:false}],[]);
  expect((await shareState(f.context(),resource))).toMatchObject({locked:true,agents:[{level:'blocked'}]});
  expect((await shareState(f.context(),'/mine/other')).agents[0].level).toBe('read');
  expect((await shareState(f.context(),'/mine/private/')).agents[0].level).toBe('blocked');
  expect(await f.db.prepare("SELECT COUNT(*) FROM audit_events WHERE operation='access.share' AND decision='allow'").first('COUNT(*)')).toBe(3);
 });
 it('rolls back an entire share and retry receipt when a change cannot be audited',async()=>{
  const expectedVersion=await version(),resource='/mine/secret',retry=key();
  const body={expectedVersion,resource,locked:true,changes:[{agentId:user.a.id,level:'blocked'}]};
  await f.db.prepare("CREATE TRIGGER abort_share BEFORE INSERT ON audit_events WHEN NEW.operation='access.lock' BEGIN SELECT RAISE(ABORT,'failed_audit'); END").run();
  expect((await put(body,retry)).status).toBe(503);
  expect(await shareState(f.context(),resource)).toMatchObject({version:expectedVersion,locked:false,agents:[{level:'none'}]});
  await f.db.prepare('DROP TRIGGER abort_share').run();
  expect((await put(body,retry)).status).toBe(200);
 });
 it('lets exactly one concurrent editor win, omits revoked agents and preserves custom bits',async()=>{
  const {a}=await setupAgent(f,false);
  await setAgentStatus(f.context(),a.id,'revoked');
  await replaceGrants(f.context(),user.a.id,3,[{prefix:'/mine/',read:false,write:true,delete:false}],[]);
  const state=await shareState(f.context(),'/mine/');
  expect(state.agents).toMatchObject([{level:'custom',bits:{write:true,read:false,delete:false}}]);
  const body={expectedVersion:state.version,resource:'/mine/'};
  const results=await Promise.all([true,false].map(askBeforeDestructive=>put({...body,askBeforeDestructive})));
  expect(results.map(r=>r.status).sort()).toEqual([200,409]);
 });
 it('versions free replacements, gates only opted-in folders and invalidates pending and ready on lock',async()=>{
  const p='/mine/work/a', created=await write(p);
  const next=await submitWrite(user.c,p,bytes('two'),'text/plain',created.result_revision,key());
  expect(next.status).toBe('succeeded');expect((await revisions(f.context(),p)).revisions).toHaveLength(2);
  await update('/mine/work/',{askBeforeDestructive:true});
  expect((await shareState(f.context(),'/mine/work/sub/')).askBefore).toEqual({on:true,inheritedFrom:'/mine/work/'});
  const deletion=await submitDelete(user.c,p,next.result_revision!,key());
  const overwrite=await submitWrite(user.c,p,bytes('three'),'text/plain',next.result_revision,key());
  await approve(f,overwrite);
  await update(p,{locked:true});
  for(const a of [deletion,overwrite])expect((await getAction(f.context(),a.id)).status).toBe('invalidated');
  const sibling=await write('/mine/workshop/b');
  expect((await submitDelete(user.c,'/mine/workshop/b',sibling.result_revision!,key())).status).toBe('succeeded');
  await update(p,{locked:false});await update('/mine/work/',{askBeforeDestructive:false});
  expect((await submitDelete(user.c,p,next.result_revision!,key())).status).toBe('succeeded');
 });
});

describe('visibility and immediate revocation',()=>{
 it('refuses each change on the next request, with a single attributed denial and no existence oracle',async()=>{
  const p='/mine/a';
  await write(p);
  const denial=async(reason:string)=>{
   const r=await read(p);
   expect(r.status).toBe(403);
   expect((await r.json() as any).error).toEqual({code:'access_denied',message:'This path is not shared with this agent. Ask the owner to share it.'});
   expect(await events(r)).toMatchObject([{agent_id:user.a.id,decision:'deny',reason_code:'access_denied',metadata:JSON.stringify({denied_by:reason})}]);
  };
  await change('/mine/','none');await denial('no_grant');
  expect((await read('/mine/absent')).status).toBe(403);
  await change('/mine/','edit');expect((await read('/mine/absent')).status).toBe(404);
  await change(p,'blocked');await denial('blocked');
  await update(p,{locked:true});await denial('locked');
  await setAgentStatus(f.context(),user.a.id,'disabled');
  const r=await read(p);expect(r.status).toBe(403);
  expect(await events(r)).toMatchObject([{agent_id:user.a.id,decision:'deny',reason_code:'agent_disabled'}]);
 });
 it('applies locks to future agents and files, bypasses for the owner, restores sharing on unlock',async()=>{
  const p='/mine/later';await update(p,{locked:true});const another=await setupAgent(f,false);
  await write(p);
  expect((await readFile(f.context(),p)).data.length).toBe(4);
  await expect(readFile(another.c,p)).rejects.toMatchObject({code:'access_denied',deniedBy:'locked'});
  await update(p,{locked:false});expect((await readFile(another.c,p)).data.length).toBe(4);
 });
 it('rechecks grants during R2 download and records intent followed by deny without bytes',async()=>{
  const p='/mine/during';await write(p);
  const env={...f.env,FILES:{get:async(k:string)=>{const obj=await f.env.FILES.get(k);await change(p,'blocked');return obj;}} as R2Bucket};
  const r=await http('/api/v1/files/content?path='+p,'GET',undefined,false,key(),env);
  expect(r.status).toBe(403);expect(await r.text()).not.toContain('demo');
  expect(await events(r)).toMatchObject([{decision:'allow',reason_code:'intent'},{decision:'deny',reason_code:'access_denied'}]);
 });
 it('guards the actual publication batch if a lock arrives after authorization without invalidation',async()=>{
  const p='/mine/staged',original=await write(p);
  await update('/mine/',{askBeforeDestructive:true});
  const proposed=await submitWrite(user.c,p,bytes('two'),'text/plain',original.result_revision,key());
  await approve(f,proposed);
  const c=f.context();let reads=0;
  c.env={...f.env,FILES:{get:async(k:string)=>{
   const obj=await f.env.FILES.get(k);
   if (++reads===2) await f.db.prepare("INSERT INTO access_rules(id,resource,effect,version,created_at) VALUES('late',?,'deny',1,0)").bind(p).run();
   return obj;
  }} as R2Bucket};
  expect((await executeAction(c,proposed.id)).status).toBe('failed');
  expect((await readFile(f.context(),p)).r.id).toBe(original.result_revision);
 });
 it('returns 503 instead of a denial if the audit cannot be written',async()=>{
  await f.db.prepare("CREATE TRIGGER stop_deny BEFORE INSERT ON audit_events WHEN NEW.decision='deny' BEGIN SELECT RAISE(ABORT,'test'); END").run();
  const r=await read('/private/file');expect(r.status).toBe(503);expect((await r.json() as any).error.code).toBe('audit_unavailable');
 });
 it('rejects invalid HTTP inputs after one decode without assigning an out-of-scope audit target',async()=>{
  for(const raw of ['/mine//x','/mine/../x','/mine/%2e%2e/x','/mine/%252e%252e/x','/mine/%252f','/mine/%00','/mine/a/','/mine/cafe%CC%81','/mine/%CD%BE']){
   const r=await get('files/metadata?path='+raw);expect(r.status).toBe(400);
   expect((await r.json() as any).error.code).toBe('invalid_path');
   expect(await f.db.prepare('SELECT target FROM audit_events WHERE request_id=?').bind(r.headers.get('x-request-id')).first('target')).toBe('/');
  }
  expect((await f.db.prepare('SELECT id FROM actions').all()).results).toHaveLength(0);
 });
 it('filters names before pagination, snippets, exact grants, identity, and retained lists',async()=>{
  const paths=['/mine/a','/mine/b','/mine/c','/mine/private/inner','/mine/z'];
  for(const p of paths)await write(p,p.endsWith('b')?'a hidden phrase':'a visible phrase');
  await change('/mine/b','read');await change('/mine/private/inner','read');
  await f.db.prepare("INSERT INTO approval_rules VALUES('listing','files.list','/',NULL,1,0)").run();
  const snapshot=await gateFileRead(user.c,'files.list','/',key(),{limit:100});
  await approve(f,snapshot!);await executeAction(f.context(),snapshot!.id);
  await f.db.prepare("DELETE FROM approval_rules WHERE id='listing'").run();
  await update('/mine/b',{locked:true});await change('/mine/private/','blocked');
  const filtered=await (await actionResult(user.c,snapshot!.id)).json() as any;
  expect(filtered.files.map((v:any)=>v.path)).toEqual(['/mine/a','/mine/c','/mine/z']);
  const first=await (await get('files?limit=2')).json() as any;
  expect(first.files.map((v:any)=>v.path)).toEqual(['/mine/a','/mine/c']);expect(first.cursor).toBeTruthy();
  const second=await (await get('files?limit=2&cursor='+encodeURIComponent(first.cursor))).json() as any;
  expect(second.files.map((v:any)=>v.path)).toEqual(['/mine/z']);expect(second.cursor).toBeNull();
  const result=async(q:string)=>{const {request_id,...data}=await (await get('files/search?q='+q)).json() as any;return data;};
  expect(await result('hidden')).toEqual(await result('absent'));
  expect((await result('visible')).files).toHaveLength(3);
  const identity=await (await get('whoami')).json() as any;expect(identity.grants.files).toEqual([]);
  expect(identity.notice).toBe('Some paths inside may be blocked.');
  await change('/mine/','none');await change('/mine/z','read');
  expect(((await (await get('files')).json() as any).files).map((r:any)=>r.path)).toEqual(['/mine/z']);
  expect((await get('files?prefix=/no/')).status).toBe(403);
 });
 it('does not let search read through file review rules or expose a hidden candidate via a cursor',async()=>{
  await write('/mine/review/a.md','sensitive');await write('/mine/b','visible');await write('/mine/c','visible');
  await f.db.prepare("INSERT INTO approval_rules VALUES('read','file.read','/mine/review/',NULL,1,0)").run();
  const result=await (await get('files?q=sensitive')).json() as any;
  expect(result.files).toEqual([]);expect(result.cursor).toBeNull();
  const first=await (await get('files?q=visible&limit=1')).json() as any;
  expect(first.files[0].snippet).toBe('visible');
  expect((await get('files?q=other&cursor='+encodeURIComponent(first.cursor))).status).toBe(400);
 });
});

describe('MCP parity and optional Keys',()=>{
 it('enforces the kill switch on every published tool and a wait already in progress',async()=>{
  const p='/mine/wait',file=await write(p);await update('/mine/',{askBeforeDestructive:true});
  const action=await submitDelete(user.c,p,file.result_revision!,key());
  const wait=callTool(user.c,'locker_action_get',{action_id:action.id,wait_seconds:3});
  await new Promise(resolve=>setTimeout(resolve,100));
  await setAgentStatus(f.context(),user.a.id,'disabled');
  expect(await wait).toMatchObject({isError:true,structuredContent:{error:{status:403,code:'agent_disabled'}}});
  const input:Record<string,object>={
   locker_identity:{},locker_search:{q:'notes'},locker_files_list:{prefix:'/'},locker_file_read:{path:p},
   locker_file_write:{path:p,create_only:true,text:'x',idempotency_key:key(),media_type:'text/plain'},
   locker_file_delete:{path:p,expected_revision:file.result_revision,idempotency_key:key()},
   locker_action_get:{action_id:action.id},locker_action_result:{action_id:action.id},locker_secrets_list:{},
   locker_proxy_request:{secret:'demo',url:'https://example.com',method:'GET',idempotency_key:key()},
  };
  for(const tool of mcpTools)expect(await callTool(user.c,tool.name,input[tool.name])).toMatchObject({isError:true,structuredContent:{error:{status:403,code:'agent_disabled'}}});
 });
 it('rechecks locked targets on MCP reads, writes, delete, status and results',async()=>{
  const p='/mine/locked',a=await submitWrite(user.c,p,bytes('abc'),'text/plain',null,key());
  await update(p,{locked:true});
  for(const [name,args] of [
   ['locker_file_read',{path:p}],['locker_file_write',{path:p,text:'test',create_only:true,media_type:'text/plain',idempotency_key:key()}],
   ['locker_file_delete',{path:p,expected_revision:a.result_revision,idempotency_key:key()}],
   ['locker_action_get',{action_id:a.id}],['locker_action_result',{action_id:a.id}],
  ] as const)expect(await callTool(user.c,name,args)).toMatchObject({isError:true,structuredContent:{error:{code:'access_denied',status:403}}});
  expect(await callTool(user.c,'locker_files_list',{prefix:'/',q:'abc'})).toMatchObject({structuredContent:{files:[],cursor:null}});
  expect((await (await get('actions')).json() as any).actions).toEqual([]);
 });
 it('removes both MCP tools, blocks direct service calls and invalidates outstanding sends while off',async()=>{
  user=await setupAgent(f);
  const pending=await submitProxy(user.c,requestFor(user.secret),key());
  const toggle=async(keys_enabled:boolean)=>http('/api/v1/owner/settings','PATCH',{expected_version:await version(),keys_enabled},true);
  const discovery=async()=>((await (await http('/mcp','POST',{jsonrpc:'2.0',id:1,method:'tools/list'})).json() as any).result.tools as any[]).map(t=>t.name);
  expect((await toggle(false)).status).toBe(200);
  expect((await getAction(f.context(),pending.id)).status).toBe('invalidated');
  expect((await discovery())).toEqual(mcpTools.filter(t=>!['locker_proxy_request','locker_secrets_list'].includes(t.name)).map(t=>t.name));
  expect((await get('secrets')).status).toBe(404);
  expect(await callTool(user.c,'locker_secrets_list',{})).toMatchObject({isError:true,structuredContent:{error:{code:'feature_disabled'}}});
  await expect(submitProxy(user.c,requestFor(user.secret),key())).rejects.toMatchObject({code:'feature_disabled'});
  expect((await http('/api/v1/owner/secrets','POST',{},true)).status).toBe(404);
  expect((await toggle(true)).status).toBe(200);expect(await discovery()).toHaveLength(mcpTools.length);
 });
});

describe('Phase 0 operation boundaries',()=>{
 it('keeps a rejected immediate publication terminal even if access returns before retry',async()=>{
  const p='/mine/now',id=key(),original=await write(p);
  // Simulate the gap before an invalidation sweep, independently of Share's eager invalidation.
  const env={...f.env,FILES:{put:f.env.FILES.put.bind(f.env.FILES),get:async(k:string)=>{
   const obj=await f.env.FILES.get(k);
   await f.db.prepare("INSERT INTO access_rules(id,resource,effect,version,created_at) VALUES('during',?,'deny',1,0)").bind(p).run();
   return obj;
  }} as R2Bucket};
  const writeAgain=(e:Env)=>submitWrite({...user.c,env:e},p,bytes('two'),'text/plain',original.result_revision,id);
  await expect(writeAgain(env)).rejects.toMatchObject({code:'access_denied',status:403});
  const action=await one(user.c,'SELECT id,status FROM actions WHERE agent_id=? AND target=?',user.a.id,p);
  expect(action?.status).toBe('invalidated');
  await update(p,{locked:false});
  expect(await writeAgain(f.env)).toMatchObject({id:action!.id,status:'invalidated'});
  expect((await readFile(f.context(),p)).r.id).toBe(original.result_revision);
 });
 it('reveals no unreadable names through action history or metadata after a write-only grant',async()=>{
  const p='/mine/write-only';
  await f.db.prepare('UPDATE access_rules SET read=0 WHERE agent_id=?').bind(user.a.id).run();
  expect((await submitWrite(user.c,p,bytes('x'),'text/plain',null,key())).status).toBe('succeeded');
  await expect(submitWrite(user.c,p,bytes('x'),'text/plain',null,key())).rejects.toMatchObject({status:409});
  for (const route of ['files?prefix=/mine/','files/metadata?path='+p,'files/content?path='+p])expect((await get(route)).status).toBe(403);
  expect(await (await get('actions')).json()).toMatchObject({actions:[],cursor:null});
 });
 it('returns not_found for authorized mutations on a missing file only',async()=>{
  for(const p of ['/mine/absent','/other/absent']) {
   const status=p.startsWith('/mine/')?404:403;
   await expect(submitDelete(user.c,p,'guess',key())).rejects.toMatchObject({status});
   await expect(submitWrite(user.c,p,bytes('x'),'text/plain','guess',key())).rejects.toMatchObject({status});
  }
 });
 it('exposes no move or rename operation and leaves source files, rules and locks intact',async()=>{
  const p='/mine/a',other='/mine/b';await write(p);await write(other);
  await change(p,'blocked');await update(other,{locked:true});
  const before=await shareState(f.context(),p);
  for (const source of [p,'/mine/'])for(const op of ['move','rename']) {
   const result=await http('/api/v1/files/'+op,'POST',{source,destination:'/elsewhere/'});
   expect(result.status).toBe(404);
  }
  expect(mcpTools.some(t=>/move|rename/.test(t.name))).toBe(false);
  expect(await shareState(f.context(),p)).toEqual(before);
  expect((await shareState(f.context(),other)).locked).toBe(true);
  for(const path of [p,other])expect((await readFile(f.context(),path)).data.length).toBe(4);
 });
});
