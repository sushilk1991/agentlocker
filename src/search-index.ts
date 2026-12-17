import { audit, auditStatement } from './audit';
import { requireOwner } from './auth';
import { fileBytes } from './files';
import { changedOne, storageError } from './file-transaction';
import { pdfText } from './pdf';
import { path } from './security';
import { assert, Context, one, statement } from './types';

// FTS5 snippet selection gets expensive on long runs of the same word.
// Bound each passage, with overlap for words crossing a boundary.
export const slots=1024;
export async function passages(data: Uint8Array, name: string, media: string) {
 const pdf = media.split(';')[0].toLowerCase()==='application/pdf' || /\.pdf$/i.test(name);
 const text = /^text\/|^application\/(?:[\w.+-]+\+)?(?:json|xml|javascript|yaml)(?:;|$)/i.test(media)
  || /\.(?:md|markdown|txt|csv|tsv|jsonl?|ya?ml|html?|xml|css|js|ts|py|rs|go|sql|log|toml|sh)$/i.test(name);
 if (!pdf && !text) return [];
 let value: string;
 if (pdf) value = await pdfText(data);
 else {
  try { value = new TextDecoder('utf-8',{fatal:true}).decode(data); }
  catch { return []; }
  if (/[\x00-\x08\x0e-\x1f]/.test(value)) return [];
 }
 const chunks:string[]=[];
 const size=16*1024;
 // D1's JSON bindings must never receive a split surrogate pair.
 const boundary=(at:number)=>at<value.length && /[\uDC00-\uDFFF]/.test(value[at]) ? at-1 : at;
 for(let i=0;i<value.length;i+=size) {
  const start=boundary(Math.max(0,i-256)), end=boundary(i+size);
  chunks.push(value.slice(start,end).replace(/[\x01\x02]/g,' '));
 }
 return chunks;
}

// These statements run in the publication batch, after the guarded pointer
// update. Never index a reservation, unapproved write or failed upload.
export function indexStatements(c:Context, name:string, revision?:string, chunks:string[]=[]) {
 const doc = 'SELECT d.id FROM search_documents d JOIN files f ON f.id=d.file_id WHERE f.path=?';
 const remove = statement(c,`DELETE FROM file_fts WHERE rowid BETWEEN (${doc})*${slots} AND (${doc})*${slots}+${slots-1}`,name,name);
 if(!revision) return [remove,statement(c,`DELETE FROM search_documents WHERE id=(${doc})`,name)];
 assert(chunks.length<slots,'too_large',413);
 const statements=[remove,
  statement(c,`INSERT INTO search_documents(file_id,revision,indexed)
   SELECT id,current_revision_id,1 FROM files WHERE path=? AND current_revision_id=? AND deleted_at IS NULL
   ON CONFLICT(file_id) DO UPDATE SET revision=excluded.revision,indexed=1`,name,revision),
  ...changedOne(c)];
 // Group passages into bounded D1 bindings rather than one query per passage.
 const parts=['',...chunks];
 for(let i=0;i<parts.length;i+=16) {
  statements.push(statement(c,`INSERT INTO file_fts(rowid,path,body)
   SELECT (${doc})*${slots}+?+key,?,value FROM json_each(?)`,name,i,name,JSON.stringify(parts.slice(i,i+16))));
 }
 return statements;
}

// One file per call keeps R2 work bounded. An explicit path also allows a
// repair. A concurrent replace/delete rolls the entire batch back.
export async function reindexFile(c:Context, target?:string) {
 requireOwner(c);
 if(target!==undefined) path(target);
 const row=await one(c,`SELECT f.path, f.current_revision_id AS revision FROM files f
  LEFT JOIN search_documents d ON d.file_id=f.id
  WHERE f.deleted_at IS NULL AND f.current_revision_id IS NOT NULL AND
  ${target===undefined ? 'd.indexed=0 ORDER BY d.id' : 'f.path=?'} LIMIT 1`,...(target===undefined?[]:[target]));
 if(!row) {
  assert(target===undefined,'not_found',404);
  await audit(c,'files.reindex','/','allow','complete');
  return {done:true};
 }
 await audit(c,'files.reindex',row.path,'allow','intent');
 const {r,data}=await fileBytes(c,row.revision);
 const chunks=await passages(data,row.path,r.media_type);
 try {
  await c.env.DB.batch([...indexStatements(c,row.path,row.revision,chunks),
   auditStatement(c,'files.reindex',row.path,'allow','indexed',{metadata:{revision:row.revision}})]);
 } catch(error) {storageError(error);}
 return {done:false,path:row.path,revision:row.revision};
}
