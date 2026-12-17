import { audit, auditStatement } from './audit';
import { requireOwner } from './auth';
import { fileBytes } from './files';
import { changedOne, storageError } from './file-transaction';
import { pdfText } from './pdf';
import { path } from './security';
import { assert, Context, one, statement } from './types';

// Limit individual D1 values while covering the full 10 MiB file limit in
// at most 40 passages. Overlap protects words at a passage boundary.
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
 const size=256*1024;
 for(let i=0;i<value.length;i+=size) {
  const start=Math.max(0,i-256), end=i+size;
  chunks.push(value.slice(start,end).replace(/[\x01\x02]/g,' '));
 }
 return chunks;
}

// These statements run in the publication batch, after the guarded pointer
// update. Never index a reservation, unapproved write or failed upload.
export function indexStatements(c:Context, name:string, revision?:string, chunks:string[]=[]) {
 const doc = 'SELECT d.id FROM search_documents d JOIN files f ON f.id=d.file_id WHERE f.path=?';
 const remove = statement(c,`DELETE FROM file_fts WHERE rowid BETWEEN (${doc})*64 AND (${doc})*64+63`,name,name);
 if(!revision) return [remove,statement(c,`DELETE FROM search_documents WHERE id=(${doc})`,name)];
 assert(chunks.length<64,'too_large',413);
 return [remove,
  statement(c,`INSERT INTO search_documents(file_id,revision,indexed)
   SELECT id,current_revision_id,1 FROM files WHERE path=? AND current_revision_id=? AND deleted_at IS NULL
   ON CONFLICT(file_id) DO UPDATE SET revision=excluded.revision,indexed=1`,name,revision),
  ...changedOne(c),
  ...['',...chunks].map((chunk,i)=>statement(c,
   `INSERT INTO file_fts(rowid,path,body) VALUES ((${doc})*64+?, ?, ?)`,name,i,name,chunk))];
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
