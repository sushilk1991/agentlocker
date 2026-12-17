import { lazy, useState, type RefObject } from 'react';
import { ApiError, type FileEntry } from '../lib/api';
import { previewLimit, previewText, useFileBytes } from '../lib/file-preview';
import { hash, visibleText } from '../lib/review';
import { reveal } from '../lib/review-diff';
import { useSession } from '../lib/session';
import { Button } from '../components/ui/button';
import { PreviewBoundary } from './preview-boundary';
import { ConfirmDialog } from '../components/ui/confirm-dialog';

export const Markdown = lazy(() => import('./markdown'));

// The signed-in shell owns this buffer so Back and route changes can't
// silently discard a draft or move it onto a later revision.
type DraftText = {base: string; original: string; text: string};
export type MarkdownDraft = {
 file: FileEntry;
 buffer: RefObject<DraftText>;
};

export default function Editor({file, buffer, modal, close, refresh}: {
 file: FileEntry; buffer: MarkdownDraft['buffer']; modal: boolean; close: () => void; refresh: () => Promise<void>;
}) {
 const {api} = useSession();
 const [snapshot, setSnapshot] = useState(() => buffer.current);
 const {base, original, text: draft} = snapshot;
 // Only the editor needs to render on each keystroke.
 function update(next: DraftText) {buffer.current = next; setSnapshot(next);}
 const [preview, setPreview] = useState(false);
 const [conflict, setConflict] = useState(false), [error, setError] = useState('');
 const [busy, setBusy] = useState(false), [confirm, setConfirm] = useState(false);
 const [comparison, setComparison] = useState<Pick<FileEntry, 'revision' | 'hash' | 'length'>>();
 const latest = useFileBytes(file.path, conflict ? comparison : undefined);
 const normalize = (s: string) => s.replace(/\r\n?/g, '\n');
 const dirty = normalize(draft) !== normalize(original);
 async function save() {
  if (busy || conflict) return;
  setBusy(true); setError('');
  try {
   const source = /\r\n/.test(original) && !/(?<!\r)\n/.test(original) ? normalize(draft).replaceAll('\n', '\r\n') : draft;
   const data = new TextEncoder().encode(source);
   if (data.length > previewLimit) throw new Error('The editor supports up to 1 MiB. Upload a file to save larger changes.');
   // Don't send a potentially large stale draft. If a write races this read,
   // If-Match still guards the actual replacement inside D1.
   const [metadata, digest] = await Promise.all([api.fileMetadata(file.path), hash(data)]);
   if (metadata.revision !== base) {setConflict(true); setPreview(false); return;}
   await api.upload(file.path, data, 'text/markdown', base, digest);
   if (api.active) {
    await refresh();
    // A remounted editor may already have a newer draft.
    if (buffer.current === snapshot) close();
   }
  } catch (err) {
   if (err instanceof ApiError && (err.status === 409 || err.code === 'not_found')) {
    setConflict(true); setPreview(false);
   } else setError(err instanceof Error ? visibleText(err.message) : 'Could not save this file.');
  } finally {setBusy(false);}
 }
 let current: string | undefined;
 if (conflict && comparison && latest.data && latest.data.length <= previewLimit) {
  try {current = previewText(latest.data);} catch { /* Keep the draft if the new revision is binary. */ }
 }
 return <section className="editor" aria-label="Markdown editor">
  <div className="reader-tools">
   <button aria-pressed={!preview} onClick={() => setPreview(false)}>Write</button>
   <button aria-pressed={preview} onClick={() => {
    if (new TextEncoder().encode(draft).length > previewLimit) {setError('Preview is limited to 1 MiB.'); return;}
    setError(''); setPreview(true);
   }}>Preview</button>
   <Button variant="ghost" disabled={busy} onClick={() => dirty ? setConfirm(true) : close()}>Cancel</Button>
   <Button data-primary={(!confirm && !modal) || undefined} variant={confirm || modal ? 'outline' : 'default'} disabled={!dirty || busy || conflict} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</Button>
  </div>
  {error && <p role="alert" className="warning">{error}</p>}
  {conflict && <div className="warning">
   <p role="alert">Changed elsewhere. <button className="text-link" disabled={busy} onClick={async () => {
    setBusy(true); setError('');
    try {setComparison(await api.fileMetadata(file.path));}
    catch (err) {setError(err instanceof Error ? visibleText(err.message) : 'Could not reload the latest revision.');}
    finally {setBusy(false);}
   }}>Reload</button>.</p>
   {current !== undefined ? <>
    <p>Review the latest text before saving your draft over it.</p>
    <pre>{reveal(current)}</pre>
    <Button variant="outline" onClick={() => {
     update({text: draft, base: comparison!.revision, original: current});
     setComparison(undefined); setConflict(false);
    }}>Keep my draft and use this version as the base</Button>
   </> : <p>{file.deleted_at ? 'This file was deleted.' : latest.error ? visibleText(latest.error.message) :
    comparison && latest.data ? 'The latest version cannot be edited here.' : 'Your draft is preserved.'}</p>}
  </div>}
  {preview ? <PreviewBoundary><Markdown text={draft} /></PreviewBoundary> : <textarea autoFocus aria-label="Markdown source" value={draft} readOnly={busy}
   onChange={e => update({...snapshot, text: e.target.value})} spellCheck={false} />}
  {confirm && <ConfirmDialog description="Discard your unsaved Markdown changes?" onConfirm={close} onCancel={() => setConfirm(false)} />}
 </section>;
}
