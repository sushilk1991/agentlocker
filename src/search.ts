import { accessPredicate, authorizeWith, ownerFileFlags } from './access';
import { audit } from './audit';
import { activeStatement, assertActive, requireOwner } from './auth';
import { slots } from './search-index';
import { fileMetadata, pageLimit } from './files';
import { base64, bytes, canonical, open, path, seal, sha, unbase64 } from './security';
import { all, assert, Context, Row, statement } from './types';

export interface SearchFilters {
 agent?: string; type?: string; change?: 'created'|'edited'; from?: number; to?: number;
}
export function searchTerms(q:string) {
 assert(typeof q==='string' && q.length<=128 && !/[\p{Cc}\p{Cs}]/u.test(q),'invalid_query');
 // No FTS grammar comes from the caller. Operators become literal words.
 const terms=q.normalize('NFC').match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu);
 assert(terms && terms.length<=16,'invalid_query');
 return terms.map(term=>'"'+term+'"*').join(' AND ');
}
export function searchFilters(input: Record<string,unknown>): SearchFilters {
 const {agent,type,change}=input;
 assert(agent===undefined || typeof agent==='string' && /^[\w-]{1,100}$/.test(agent),'invalid_query');
 assert(type===undefined || typeof type==='string' && /^[.]?[\w+-]{1,64}(?:\/[\w.+-]{1,64})?$/.test(type),'invalid_query');
 assert(change===undefined || change==='created'||change==='edited','invalid_query');
 function timestamp(t:unknown) {
  if(t===undefined)return;
  assert(/^\d{1,16}$/.test(String(t)) && Number.isSafeInteger(Number(t)),'invalid_query');
  return Number(t);
 }
 const from=timestamp(input.from),to=timestamp(input.to);
 assert(from===undefined || to===undefined || from<=to,'invalid_time_range');
 return {agent,type,change,from,to};
}

// Offsets are in JS string units in the plain snippet. Never return HTML.
export function highlight(sample:string) {
 let snippet='',start=-1;
 const highlights:[number,number][]=[];
 for(const char of sample) {
  if(char==='\x01')start=snippet.length;
  else if(char==='\x02') {
   if(start>=0)highlights.push([start,snippet.length]);
   start=-1;
  } else snippet+=char;
 }
 return {snippet,highlights};
}

export async function searchFiles(c:Context,prefix:string,limit:number,cursor:string|undefined,q:string|undefined,filters:SearchFilters={}) {
 path(prefix,true);pageLimit(limit);
 const [[config]]=await authorizeWith(c,'list',prefix,[statement(c,'SELECT config_version FROM settings WHERE id=1')]);
 assert(config,'not_configured',503);const version=config.config_version;
 const owner=c.actor.kind==='owner';
 if(q===undefined)requireOwner(c); // The owner's recent-files palette.
 const match=q===undefined ? null : searchTerms(q);
 const {agent,type,change,from,to}=searchFilters({...filters});
 const identity=owner?'owner':'agent:'+c.actor.agentId;
 const scope=await sha(canonical({prefix,q,filters,version}));
 let rank=-1, modified=0, after='';
 if(cursor!==undefined) {
  try {
   assert(cursor.length<=8192,'invalid_cursor');
   const envelope=JSON.parse(new TextDecoder().decode(unbase64(cursor)));
   const value=JSON.parse(await open(c.env,'search.cursor',identity,1,envelope.cipher,envelope.nonce,envelope.keyVersion));
   assert(value.scope===scope && [0,1].includes(value.rank) && Number.isSafeInteger(value.modified),'invalid_cursor');
   after=path(value.after);rank=value.rank;modified=value.modified;
  } catch {assert(false,'invalid_cursor');}
 }
 const clauses=['f.deleted_at IS NULL','r.uploaded=1','substr(f.path,1,length(?))=?'];
 const args:(string|number)[]=[prefix,prefix];
 if(match){clauses.push('file_fts MATCH ?');args.push(match);}
 if(!owner) {
  clauses.push(accessPredicate('read','q.agent','f.path'),
   `(file_fts.rowid%${slots}=0 OR NOT EXISTS(SELECT 1 FROM approval_rules p WHERE p.operation='file.read'
     AND (p.prefix IS NULL OR substr(f.path,1,length(p.prefix))=p.prefix)))`);
 }
 if(type) {
  if(type.includes('/')) {
   clauses.push("lower(trim(substr(r.media_type,1,instr(r.media_type||';',';')-1)))=?");args.push(type.toLowerCase());
  } else {
   const extension='.'+type.toLowerCase().replace(/^\./,'');
   clauses.push('lower(substr(f.path,-length(?)))=?');args.push(extension,extension);
  }
 }
 // Filter against the same successful write, even after another author edited
 // the file or the original revision left history.
 if(agent || change) {
  const conditions=["w.status='succeeded'","w.operation='file.write'",'w.target=f.path'];
  if(agent){conditions.push('w.agent_id=?');args.push(agent);}
  if(change)conditions.push('w.target_revision IS '+(change==='created'?'':'NOT ')+'NULL');
  if(from!==undefined){conditions.push('w.updated_at>=?');args.push(from);}
  if(to!==undefined){conditions.push('w.updated_at<=?');args.push(to);}
  clauses.push(`EXISTS(SELECT 1 FROM actions w WHERE ${conditions.join(' AND ')})`);
 } else {
  if(from!==undefined){clauses.push('f.modified_at>=?');args.push(from);}
  if(to!==undefined){clauses.push('f.modified_at<=?');args.push(to);}
 }
 // Corpus-wide BM25 would let hidden files influence visible ordering.
 // Materialize only readable hits, rank path hits first, then newest files.
 // Rejoin just this page for snippets, all in one D1 snapshot.
 // The empty owner palette can use files_recent and skip the text index.
 const page=match ? `hits AS MATERIALIZED (
   SELECT f.id,f.path,f.modified_at,min(file_fts.rowid) AS part
   FROM file_fts JOIN search_documents d ON d.id=file_fts.rowid/${slots}
   JOIN files f ON f.id=d.file_id AND f.current_revision_id=d.revision
   JOIN file_revisions r ON r.id=d.revision CROSS JOIN q
   WHERE ${clauses.join(' AND ')} GROUP BY f.id
  ), page AS MATERIALIZED (
   SELECT *, (part%${slots}!=0) AS priority FROM hits
   WHERE ((part%${slots}!=0),-modified_at,path)>(?, ?, ?)
   ORDER BY priority,modified_at DESC,path LIMIT ?
  )` : `page AS MATERIALIZED (
   SELECT f.id,f.path,f.modified_at,0 AS priority
   FROM files f JOIN file_revisions r ON r.id=f.current_revision_id
   WHERE ${clauses.join(' AND ')} AND (0,-f.modified_at,f.path)>(?, ?, ?)
   ORDER BY f.modified_at DESC,f.path LIMIT ?
  )`;
 const rows=await all(c,`WITH q(agent) AS (SELECT ?), ${page}
  SELECT f.*,r.length,r.hash,r.media_type,r.agent_id,r.token_id,r.author_kind,page.priority
   ${owner?ownerFileFlags:''}
   ${match?",substr(snippet(file_fts,-1,char(1),char(2),'…',20),1,768) AS sample":''}
  FROM page JOIN files f ON f.id=page.id JOIN file_revisions r ON r.id=f.current_revision_id
  ${match?'JOIN file_fts ON file_fts.rowid=page.part WHERE file_fts MATCH ?':''}
  ORDER BY page.priority,page.modified_at DESC,page.path`,
 c.actor.agentId,...args,rank,-modified,after,limit+1,...(match?[match]:[]));
 const last=rows[limit-1];
 const next=rows.length>limit ? base64(bytes(JSON.stringify(await seal(c.env,'search.cursor',identity,1,
  canonical({scope,rank:last.priority,modified:last.modified_at,after:last.path}))))) : null;
 const files=rows.slice(0,limit).map(row=>({...fileMetadata(row),created_at:row.created_at,...(match?highlight(row.sample):{})}));
 if(!owner) {
  const [credential,unchanged]=await c.env.DB.batch<Row>([activeStatement(c),
   statement(c,'SELECT 1 FROM settings WHERE id=1 AND config_version=?',version)]);
  assertActive(credential.results[0]);assert(unchanged.results.length,'policy_changed',409);
 }
 await audit(c,'files.search',prefix,'allow','listed');
 return {files,cursor:next};
}
