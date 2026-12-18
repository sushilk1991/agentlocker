import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowLeft, Ellipsis, History, Pencil, Share2 } from 'lucide-react';
import { ByteReview } from '../components/byte-review';
import { Button } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import type { FileEntry, FileRevision } from '../lib/api';
import { extension, format, previewLimit, previewText, useFileBytes } from '../lib/file-preview';
import { author, stamp, type useOwnerTask } from '../lib/management';
import { visibleText } from '../lib/review';
import { useSession } from '../lib/session';
import Editor, { Markdown, type MarkdownDraft } from './editor';
import { PreviewBoundary } from './preview-boundary';
import './reader.css';

const Versions = lazy(() => import('./versions'));
const Pdf = lazy(() => import('./pdf').then(m => ({default: m.PdfViewer})));
const Html = lazy(() => import('./html'));
const ImageViewer = lazy(() => import('./image'));
const Table = lazy(() => import('./data').then(m => ({default: m.CsvViewer})));
const Json = lazy(() => import('./data').then(m => ({default: m.JsonViewer})));

function Preview({file, bytes, text}: {file: FileEntry; bytes: Uint8Array; text?: string}) {
 const kind = format(file);
 if (kind === 'pdf') return <Pdf bytes={bytes} />;
 if (kind === 'image') return <ImageViewer path={file.path} bytes={bytes} />;
 if (text === undefined) return <p>Invalid UTF-8. Use View raw or download the original.</p>;
 // Never parse a truncated document as if we had the complete JSON, CSV or markup.
 if (bytes.length > previewLimit) return <><pre className="plain-text">{visibleText(text)}</pre><p>Download to see the rest.</p></>;
 if (kind === 'markdown') return <Markdown text={text} />;
 if (kind === 'html') return <Html text={text} />;
 if (kind === 'table') return <Table text={text} tsv={extension(file.path) === 'tsv'} />;
 if (kind === 'json') return <Json text={text} />;
 return <pre className="plain-text">{visibleText(text)}</pre>;
}

interface Props {
 draft?: MarkdownDraft['buffer']; edit: (text?: string) => void;
 file: FileEntry; modal: boolean; task: ReturnType<typeof useOwnerTask>; back: () => void; share: () => void;
 download: (revision?: string) => void; remove: () => void; replace: () => void; refresh: () => Promise<void>;
 restore: (source: FileRevision) => void;
}

export function Reader({draft, edit, file, modal, task, back, share, download, remove, replace, refresh, restore}: Props) {
 const {api} = useSession(), kind = format(file);
 const [mode, setMode] = useState<'read' | 'raw' | 'history'>(file.deleted_at ? 'history' : 'read');
 const [menu, setMenu] = useState(false);
 const more = useRef<HTMLButtonElement>(null), trigger = useRef<HTMLButtonElement>(null);
 const editing = draft !== undefined, history = !editing && mode === 'history', raw = mode === 'raw';
 const primary = !history && !editing && !modal;
 const list = useInfiniteQuery({queryKey: ['revisions', file.path, file.revision, file.deleted_at],
  initialPageParam: null as string | null, gcTime: 0,
  queryFn: ({pageParam, signal}) => api.revisions(file.path, pageParam, signal), getNextPageParam: page => page.cursor ?? undefined});
 const revisions = list.data?.pages.flatMap(page => page.revisions) ?? [];
 const count = revisions[0]?.total;
 const content = useFileBytes(file.path, !history && (raw || (!file.deleted_at && kind !== 'binary')) ? file : undefined);
 const text = useMemo(() => {
  if (!content.data || kind === 'binary' || kind === 'image' || kind === 'pdf') return;
  try {return previewText(content.data);} catch {return;}
 }, [content.data, kind]);
 const toggleVersions = () => {
  if (!history) void list.refetch();
  setMode(history ? 'read' : 'history'); trigger.current?.focus();
 };
 const toggleLock = () => void task.run(async () => {
  const current = await api.access(file.path, new AbortController().signal);
  if (current.locked !== file.locked) {await refresh(); throw new Error('Changed elsewhere. Reload.');}
  await api.share(current.version, file.path, {locked: !current.locked});
  await refresh(); return current.locked ? 'File unlocked.' : 'File locked.';
 });
 useEffect(() => {
  function shortcut(e: KeyboardEvent) {
   if (modal || editing || e.repeat || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey ||
       !(e.target instanceof HTMLElement) || e.target.closest('input,textarea,select,[contenteditable],[role=dialog],[role=alertdialog]') ||
       (e.target !== document.body && !e.target.closest('#reader,.file-row[aria-current]'))) return;
   switch (e.key.toLowerCase()) {
    case 's': share(); break;
    case 'v': toggleVersions(); break;
    case 'l': toggleLock(); break;
    case 'escape':
     if (menu) {setMenu(false); more.current?.focus();}
     else if (history || raw) {setMode('read'); trigger.current?.focus();}
     else back();
     break;
    default: return;
   }
   e.preventDefault();
  }
  document.addEventListener('keydown', shortcut);
  return () => document.removeEventListener('keydown', shortcut);
 });
 return <article id="reader" data-mode={editing ? 'edit' : mode}>
  <div className="reader-heading">
   {!editing && <Button className="file-back" variant="ghost" aria-label="Back to folder" onClick={back}><ArrowLeft size={16} /></Button>}
   <div className="reader-title">
    <h2 title={visibleText(file.path)}><bdi>{visibleText(file.path.split('/').at(-1)!)}</bdi></h2>
    <p>{file.deleted_at ? 'Deleted' : <><span>Edited by </span><bdi>{file.author_kind === 'owner' ? 'Owner' : visibleText(file.agent_name ?? 'an agent')}</bdi></>}
     <time title={stamp(file.modified_at)}> · {new Date(file.modified_at).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})}</time>
    </p>
   </div>
   {!editing && <>
    <Button variant={primary ? 'default' : 'outline'} data-primary={primary || undefined} aria-label={'Share ' + visibleText(file.path)} disabled={task.busy} onClick={share}><Share2 size={16} />Share</Button>
    <div className="file-actions" onBlur={e => {if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false);}}>
     <Button ref={more} variant="ghost" aria-label="File actions" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis size={16} /></Button>
     {menu && <div className="file-menu" onClick={() => setMenu(false)}>
      {!file.deleted_at && <><button onClick={() => download()}>Download file</button><button onClick={replace}>Replace file</button></>}
      <button disabled={task.busy} onClick={toggleLock}>{file.locked ? 'Unlock file' : 'Lock file'}</button>
      {!file.deleted_at && <button className="delete" onClick={() => {more.current?.focus(); remove();}}>Delete file</button>}
     </div>}
    </div>
   </>}
  </div>
  <div className="reader-content">
   {!editing && <div className="reader-tools mode-tools">
    <button ref={trigger} onClick={toggleVersions}>{history ? <><ArrowLeft size={16} />Back to file</> :
     <><History size={16} />{count === undefined ? 'Versions' : count + (count === 1 ? ' version' : ' versions')}</>}</button>
    {!history && <><button aria-pressed={raw} onClick={() => setMode(raw ? 'read' : 'raw')}>{raw ? 'Hide raw' : 'View raw'}</button>
     {!file.deleted_at && kind === 'markdown' && <button disabled={text === undefined || file.length! > previewLimit} onClick={() => edit(text)}><Pencil size={16} />Edit</button>}</>}
   </div>}
   <Suspense fallback={<Skeleton />}>
    {editing ? <Editor file={file} buffer={draft} modal={modal} close={() => {edit(); setMode('read');}} refresh={refresh} /> :
     history ? <>
      {list.isPending && <Skeleton />}
      {!list.isPending && (task.error || (revisions.length > 0 && !file.deleted_at && revisions[0].revision !== file.revision)) &&
       <Button variant="outline" disabled={task.busy} onClick={() => void refresh()}>Reload file</Button>}
      {list.error && <p role="alert" className="warning">{visibleText(list.error.message)} <Button variant="outline" onClick={() => void list.refetch()}>Reload revisions</Button></p>}
      {list.data && <Versions key={file.revision + ":" + file.deleted_at} file={file} revisions={revisions} busy={task.busy} modal={modal}
       restore={restore} download={download} more={list.hasNextPage && !list.isFetchingNextPage ? () => void list.fetchNextPage() : undefined} />}
     </> : <>
      {content.isLoading && <Skeleton />}
      {content.error && <p role="alert" className="warning">{visibleText(content.error.message)}</p>}
      {raw ? <section aria-label="Raw file">
       <pre>{`Revision: ${file.revision}\n${file.length ?? 0} bytes · ${visibleText(file.media_type ?? 'content expired')}\nSHA-256: ${file.hash ?? 'content expired'}\nAuthor: ${author(file)}`}</pre>
       {content.data && <ByteReview bytes={content.data} />}
      </section> : file.deleted_at ? <p>Deleted · {stamp(file.deleted_at)}. Open Versions to restore retained content.</p> :
       kind === 'binary' ? <><p>{visibleText(file.media_type ?? 'Unknown file type')} · {file.length?.toLocaleString()} B</p><Button variant="outline" onClick={() => download()}>Download file</Button></> :
       content.data && <PreviewBoundary key={file.revision}><Preview file={file} bytes={content.data} text={text} /></PreviewBoundary>}
     </>}
   </Suspense>
  </div>
 </article>;
}
