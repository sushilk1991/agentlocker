import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { share } from '../src/access';
import { setAgentStatus } from '../src/agents';
import { actionResult, executeAction } from '../src/approvals';
import { submitWrite, submitDelete, submitRestore } from '../src/file-actions';
import { handleRequest } from '../src/index';
import { highlight, searchTerms } from '../src/search';
import { passages, reindexFile } from '../src/search-index';
import { bytes } from '../src/security';
import { approve, key, setupAgent } from './approval-helpers';
import { database } from './helpers';

describe('literal FTS terms and plain highlights',()=>{
 it.each(['', '  ', ':"*', 'a\0b', 'a'.repeat(129), 'x '.repeat(17)])('rejects malformed or excessive input %#',q=>{
  expect(()=>searchTerms(q)).toThrow('invalid query');
 });
 it('keeps Unicode characters intact at both edges of overlapping passages',async()=>{
  const text=' '.repeat(16127)+'🌱'+' '.repeat(254)+'🌱';
  const parts=await passages(bytes(text),'/notes.md','text/markdown');
  expect(parts).toHaveLength(2);
  for(const part of parts)expect(part).not.toMatch(/\p{Cs}/u);
 });
 it('quotes every token including operators, field selectors and unbalanced quotes',()=>{
  expect(searchTerms('path:"café* OR NOT -NEAR(foo,9)')).toBe('"path"* AND "café"* AND "OR"* AND "NOT"* AND "NEAR"* AND "foo"* AND "9"*');
  expect(highlight('🌱 \x01<em>\x02')).toEqual({snippet:'🌱 <em>',highlights:[[3,7]]});
 });
});

let f:Awaited<ReturnType<typeof database>>,user:Awaited<ReturnType<typeof setupAgent>>;
const write=(p:string,t:string,media='text/plain',revision:string|null=null)=>submitWrite(f.context(),p,bytes(t),media,revision,key());
const rule=async(resource:string,params:object)=>share(f.context(),{expectedVersion:await f.db.prepare('SELECT config_version FROM settings').first('config_version'),resource,...params},key());
const change=(p:string,level:string)=>rule(p,{changes:[{agentId:user.a.id,level}]});
const http=(route:string,owner=false,method='GET',body?:string,extra:Record<string,string>={})=>
 handleRequest(new Request(f.env.PUBLIC_ORIGIN+route,{method,headers:{authorization:'Bearer '+(owner?f.env.OWNER_TOKEN:user.t.token),
  'idempotency-key':key(),'content-type':'application/json',accept:'application/json, text/event-stream',...extra},body}),f.env,f.context().ctx);
const rpc=(name:string,args:object)=>http('/mcp',false,'POST',JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}));
const search=(q:string,filters:Record<string,string>={},owner=false)=>http('/api/v1/'+(owner?'owner/':'')+'files/search?'+new URLSearchParams({q,...filters}),owner);
async function data(r:Response) {
 const body=await r.json() as any;
 const {request_id,...rest}=body.result?.structuredContent??body;
 return rest;
}
async function events(r:Response) {
 return (await f.db.prepare("SELECT * FROM audit_events WHERE request_id=? AND operation!='mcp.request' ORDER BY id")
  .bind(r.headers.get('x-request-id')).all()).results;
}
describe('published index and live permissions',()=>{
 beforeEach(async()=>{f=await database();user=await setupAgent(f,false);});
 afterEach(async()=>{await f?.runtime.dispose();});

 it('finds text and PDF passages, never binary content, and tracks replace, soft delete and restore',async()=>{
  const name='/mine/plan.md',first=await write(name,'🌱 Cultivate dragonfruit.','text/markdown');
  await write('/mine/archive.bin','dragonfruit','application/octet-stream');
  await write('/mine/paper.pdf','%PDF-1.4\n1 0 obj\n<<>>\nstream\nBT (dragonfruit recipe) Tj ET\nendstream\nendobj\n%%EOF','application/pdf');
  const hits=await data(await search('dragon'));
  expect(hits.files.map((v:any)=>v.path).sort()).toEqual(['/mine/paper.pdf',name]);
  for(const file of hits.files) {
   const [start,end]=file.highlights[0];
   expect(file.snippet.slice(start,end)).toBe('dragonfruit');
  }
  expect((await data(await search('archive'))).files[0].path).toBe('/mine/archive.bin');
  const next=await write(name,'kiwifruit','text/plain',first.result_revision);
  expect((await data(await search('dragon'))).files).toHaveLength(1);
  await submitDelete(f.context(),name,next.result_revision!,key());
  for(const term of ['kiwifruit','plan'])expect(await data(await search(term))).toEqual({files:[],cursor:null});
  await submitRestore(f.context(),first.result_revision!,next.result_revision!,key());
  expect((await data(await search('dragon'))).files).toHaveLength(2);
  expect(await data(await search('kiwifruit'))).toEqual({files:[],cursor:null});
 });

 it('pages the owner’s recent files without reading text and requires agent queries',async()=>{
  await write('/mine/a.md','alpha');await write('/mine/b.md','beta');await write('/mine/c.txt','later');
  const base='/api/v1/files/search';
  expect((await http(base)).status).toBe(400);
  const filtered='/api/v1/owner/files/search?type=md&limit=1';
  const first=await data(await http(filtered,true));
  expect(first.files[0]).not.toHaveProperty('snippet');
  const next=await data(await http(filtered+'&cursor='+encodeURIComponent(first.cursor),true));
  expect(next.cursor).toBeNull();
  expect([...first.files,...next.files].map(file=>file.path).sort()).toEqual(['/mine/a.md','/mine/b.md']);
 });

 it('indexes a late UTF-8 passage once and treats hostile search syntax as data',async()=>{
  await write('/mine/data.json',('notes '.repeat(47000))+'photograph','application/json');
  for(const term of ['notes','photograph','"photograph','photo*'])expect((await data(await search(term))).files).toHaveLength(1);
  for(const term of ['notes OR photograph','body:notes','NEAR(notes,3)','notes NOT absent','" OR 1=1 --']) {
   expect(await data(await search(term))).toEqual({files:[],cursor:null});
  }
  for(const term of ['*','""','x'.repeat(129)])expect((await search(term)).status).toBe(400);
 });

 it('binds author, extension/MIME, date, folder and create/edit filters to a published change',async()=>{
  const path='/mine/work/notes.MD',start=Date.now()-100;
  const v=await submitWrite(user.c,path,bytes('alpha'),'text/markdown',null,key());
  await write(path,'alpha beta','text/markdown; charset=utf-8',v.result_revision);
  await write('/mine/workshop/notes.md','alpha','text/markdown');
  const filters={agent:user.a.id,prefix:'/mine/work/',type:'md',change:'created',from:String(start),to:String(Date.now()+100)};
  for(const owner of [false,true]){
   expect((await data(await search('alpha',filters,owner))).files.map((v:any)=>v.path)).toEqual([path]);
   expect((await data(await search('alpha',{type:'text/markdown'},owner))).files).toHaveLength(2);
   for(const override of [{agent:'missing'},{type:'.pdf'},{change:'edited'},{to:String(start)}])
    expect((await data(await search('alpha',{...filters,...override},owner))).files).toEqual([]);
  }
  for(const invalid of [{type:'%md'},{change:'bad'},{from:'9',to:'2'},{from:'1e3'},{prefix:'work'}])
   expect((await search('alpha',invalid)).status).toBe(400);
 });

 it('cannot republish an obsolete R2 snapshot on reindex, or release results when audit fails',async()=>{
  const path='/mine/race',v=await write(path,'obsolete');
  const c=f.context();
  c.env={...f.env,FILES:{get:async(k:string)=>{
   const old=await f.env.FILES.get(k);
   await write(path,'current','text/plain',v.result_revision);
   return old;
  }} as R2Bucket};
  await expect(reindexFile(c,path)).rejects.toMatchObject({code:'revision_or_policy_conflict'});
  expect((await data(await search('current'))).files).toHaveLength(1);
  expect((await data(await search('obsolete'))).files).toHaveLength(0);
  expect((await http('/api/v1/owner/files/reindex?path='+path,true,'POST')).status).toBe(200);
  await f.db.prepare("CREATE TRIGGER stop_search BEFORE INSERT ON audit_events WHEN NEW.operation='files.search' BEGIN SELECT RAISE(ABORT,'unavailable'); END").run();
  const failed=await search('current');expect(failed.status).toBe(503);expect(JSON.stringify(await data(failed))).not.toContain(path);
 });

 it('keeps filters through review, prevents hidden bodies and rechecks a retained result after a lock',async()=>{
  await write('/mine/one.txt','reviewable');await write('/mine/other.md','reviewable');
  await f.db.prepare("INSERT INTO approval_rules VALUES('listing','files.list','/',NULL,1,0)").run();
  const response=await search('reviewable',{type:'txt'});expect(response.status).toBe(202);
  expect(await events(response)).toMatchObject([{operation:'files.search',decision:'pending'}]);
  const pending=await data(response);await approve(f,pending);await executeAction(f.context(),pending.id);
  expect((await (await actionResult(user.c,pending.id)).json() as any).files.map((v:any)=>v.path)).toEqual(['/mine/one.txt']);
  await rule('/mine/one.txt',{locked:true});
  expect(await data(await actionResult(user.c,pending.id))).toEqual({files:[],cursor:null});
 });

 it('keeps read-reviewed bodies, expired grants and another identity’s cursor out of results',async()=>{
  for(const name of ['/mine/rev/topsecret.md','/mine/rev/doc.md','/mine/open.md','/other/x.md'])await write(name,'classified body');
  await f.db.prepare("INSERT INTO approval_rules VALUES('read-review','file.read','/mine/rev/',NULL,1,0)").run();
  const absent=await data(await search('absent'));
  expect((await data(await search('classified'))).files.map((v:any)=>v.path)).toEqual(['/mine/open.md']);
  // A path term combined with a body term must not confirm the hidden body.
  expect(await data(await search('topsecret classified'))).toEqual(absent);
  const hit=(await data(await search('topsecret'))).files;
  expect(hit.map((v:any)=>[v.path,v.snippet])).toEqual([['/mine/rev/topsecret.md','/mine/rev/topsecret.md']]);
  await change('/other/x.md','read');
  expect((await data(await search('classified',{prefix:'/'}))).files.map((v:any)=>v.path).sort()).toEqual(['/mine/open.md','/other/x.md']);
  // Expiry takes effect on the next query, without a policy version change.
  await f.db.prepare("UPDATE access_rules SET expires_at=1 WHERE resource='/other/x.md'").run();
  expect((await data(await search('classified'))).files.map((v:any)=>v.path)).toEqual(['/mine/open.md']);
  const other=await setupAgent(f,false);
  const as=(token:string,cursor:string,owner=false)=>handleRequest(new Request(f.env.PUBLIC_ORIGIN+'/api/v1/'+(owner?'owner/':'')+'files/search?'+
   new URLSearchParams({q:'classified',limit:'1',cursor}),{headers:{authorization:'Bearer '+token}}),f.env,f.context().ctx);
  await write('/mine/second.md','classified');
  const mine=(await data(await search('classified',{limit:'1'}))).cursor, owners=(await data(await search('classified',{limit:'1'},true))).cursor;
  expect(mine&&owners).toBeTruthy();
  for(const r of [await as(other.t.token,mine),await as(f.env.OWNER_TOKEN,mine,true),await as(user.t.token,owners)]) {
   expect(r.status).toBe(400);expect((await data(r)).error.code).toBe('invalid_cursor');
  }
 });

 for(const transport of ['HTTP','MCP']) {
  const mcp=transport==='MCP';
  const find=(term:string,params:Record<string,any>={})=>mcp?rpc('locker_search',{q:term,...params}):search(term,params);
  it(transport+' applies ACL before ranking, cursor and snippets, including the very next request',async()=>{
   for(const file of ['/mine/a','/mine/b','/mine/locked','/mine/blocked','/other/outside'])await write(file,'shared '+file.split('/').pop()+'only');
   await change('/mine/blocked','blocked');await rule('/mine/locked',{locked:true});
   const absent=await data(await find('absent'));
   expect(absent).toEqual({files:[],cursor:null});
   for(const term of ['lockedonly','blockedonly','outsideonly','blocked','locked'])expect(await data(await find(term))).toEqual(absent);
   const list=mcp?await rpc('locker_files_list',{prefix:'/'}):await http('/api/v1/files');
   expect((await data(list)).files.map((v:any)=>v.path)).toEqual(['/mine/a','/mine/b']);
   expect(await events(list)).toMatchObject([{operation:'files.list',decision:'allow',target:'/'}]);
   const first=await find('shared',{limit:1});
   const page=await data(first);
   expect(page.files).toHaveLength(1);expect(page.cursor).toBeTruthy();
   expect(await events(first)).toMatchObject([{operation:'files.search',decision:'allow',target:'/'}]);
   const end=await data(await find('shared',{limit:1,cursor:page.cursor}));
   expect(end.cursor).toBeNull();expect([...page.files,...end.files].map(v=>v.path).sort()).toEqual(['/mine/a','/mine/b']);
   expect((await data(await find('shared',{type:'md',cursor:page.cursor}))).error.code).toBe('invalid_cursor');
   expect((await data(await search('shared',{},true))).files).toHaveLength(5);
   await change('/mine/a','blocked');expect(await data(await find('aonly'))).toEqual(absent);
   await change('/mine/b','read');await change('/mine/','none');
   expect((await data(await find('shared'))).files.map((v:any)=>v.path)).toEqual(['/mine/b']);
   await change('/mine/b','none');
   expect((await data(await find('shared'))).error.code).toBe('access_denied');
  });

  it(transport+' attributes each denied file operation exactly once without checking file existence',async()=>{
   const path='/private/x',prefix='/private/',url='/api/v1/files/content?path='+path,rev=key();
   const denied=async(r:Response,operation:string,target:string)=>{
    if(!mcp)expect(r.status).toBe(403);
    expect((await data(r)).error.code).toBe('access_denied');
    expect(await events(r)).toMatchObject([{agent_id:user.a.id,token_id:user.t.id,operation,target,
     decision:'deny',result:'access_denied',reason_code:'access_denied'}]);
   };
   await denied(mcp?await rpc('locker_file_read',{path}):await http(url),'file.read',path);
   await denied(mcp?await rpc('locker_file_write',{path,text:'x',create_only:true,media_type:'text/plain',idempotency_key:key()})
    :await http(url,false,'PUT','x',{'if-none-match':'*','content-type':'text/plain'}),'file.write',path);
   await denied(mcp?await rpc('locker_file_delete',{path,expected_revision:rev,idempotency_key:key()})
    :await http(url,false,'DELETE',undefined,{'if-match':'"'+rev+'"'}),'file.delete',path);
   await denied(mcp?await rpc('locker_files_list',{prefix}):await http('/api/v1/files?prefix='+prefix),'files.list',prefix);
   await denied(await find('x',{prefix}),'files.search',prefix);
  });

  it(transport+' audits each operation, then refuses the first request after disable',async()=>{
   const path='/mine/record.md',url='/api/v1/files/content?path='+path;
   const checked=async(r:Response,operation:string,result:string,target=path,decision='allow')=>{
    const rows=await events(r);
    expect(rows.filter(row=>row.result!=='intent'&&row.result!=='reserved'&&row.result!=='accepted')).toMatchObject([
     {agent_id:user.a.id,token_id:user.t.id,operation,target,decision,result},
    ]);
    return data(r);
   };
   const written=await checked(mcp?await rpc('locker_file_write',{path,text:'hello',media_type:'text/plain',create_only:true,idempotency_key:key()})
    :await http(url,false,'PUT','hello',{'if-none-match':'*','content-type':'text/plain'}),'file.write','written');
   const read=mcp?await rpc('locker_file_read',{path}):await http(url);
   expect((await events(read)).map(row=>[row.operation,row.result,row.target,row.agent_id])).toEqual([
    ['file.read','intent',path,user.a.id],['file.read','read',path,user.a.id]]);
   await read.arrayBuffer();
   await checked(mcp?await rpc('locker_files_list',{prefix:'/'}):await http('/api/v1/files'),'files.list','listed','/');
   await checked(await find('hello'),'files.search','listed','/');
   await checked(mcp?await rpc('locker_file_delete',{path,expected_revision:written.result_revision,idempotency_key:key()})
    :await http(url,false,'DELETE',undefined,{'if-match':'"'+written.result_revision+'"'}),'file.delete','deleted');
   expect((await find('hello')).status).toBe(200);
   await setAgentStatus(f.context(),user.a.id,'disabled');
   const denied=await find('hello');expect(denied.status).toBe(403);
   const all=await f.db.prepare('SELECT decision,reason_code,agent_id FROM audit_events WHERE request_id=?').bind(denied.headers.get('x-request-id')).all();
   expect(all.results).toEqual([{decision:'deny',reason_code:'agent_disabled',agent_id:user.a.id}]);
  });
 }
});
