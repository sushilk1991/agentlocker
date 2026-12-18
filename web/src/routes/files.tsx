import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, FileText, Folder, Lock, Share2, Upload, Users } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { Share } from '../components/share';
import { ByteReview } from '../components/byte-review';
import type { FileEntry, FileRevision } from '../lib/api';
import { useSession } from '../lib/session';
import { hash, visibleText } from '../lib/review';
import { author, saveDownload, stamp, useOwnerTask } from '../lib/management';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Skeleton } from '../components/ui/skeleton';
import { ConfirmDialog } from '../components/ui/confirm-dialog';

export default function Files() {
 const {api} = useSession(), client = useQueryClient(), task = useOwnerTask();
 const [params, setParams] = useSearchParams();
 const selected = params.get('open') ?? params.get('file');
 const prefix = params.get('prefix') ?? (selected ? selected.slice(0,selected.lastIndexOf('/')+1) : '/');
 const [sharedPath, setSharing] = useState<string>(), [sort, setSort] = useState('name');
 const sharing = sharedPath ?? (params.get('share')==='1' ? selected : null);
 const [target, setTarget] = useState<FileEntry>(), [history, setHistory] = useState<FileEntry>();
 const [confirm, setConfirm] = useState<{description: string; run: () => Promise<void>}>();
 const uploadPanel = useRef<HTMLDetailsElement>(null), uploadForm = useRef<HTMLFormElement>(null), input = useRef<HTMLInputElement>(null);
 const files = useInfiniteQuery({queryKey: ['files', prefix], initialPageParam: null as string | null,
  queryFn: ({pageParam, signal}) => api.files(prefix, pageParam, signal), getNextPageParam: page => page.cursor ?? undefined});
 function reset() {setTarget(undefined); uploadForm.current?.reset();}
 async function changed() {await client.invalidateQueries({queryKey: ['files']});}
 async function upload(event: FormEvent<HTMLFormElement>) {
  event.preventDefault(); if (task.busy) return;
  const form = new FormData(event.currentTarget), file = form.get('bytes') as File, path = target?.path ?? String(form.get('path'));
  await task.run(async () => {
   if (!file || file.size > 10 * 1024 * 1024) throw new Error('Choose a file of at most 10 MiB.');
   const bytes = new Uint8Array(await file.arrayBuffer()), digest = await hash(bytes);
   if (!api.active) return;
   const work = async () => {
    await api.upload(path, bytes, file.type || 'application/octet-stream', target?.revision, digest);
    if (!api.active) return;
    reset(); setHistory(undefined); await changed(); return 'File saved.';
   };
   if (target) setConfirm({description: `Replace ${visibleText(path)} at exactly revision ${target.revision}? Current SHA-256: ${target.hash}. New file: ${bytes.length} bytes. New SHA-256: ${digest}`, run: async () => {await task.run(work);}});
   else return work();
  });
 }
 function remove(file: FileEntry) {
  setConfirm({description: `Delete ${visibleText(file.path)} at exactly revision ${file.revision}? SHA-256: ${file.hash}. Retained content can be restored until its deadline.`, run: async () => {await task.run(async () => {
   await api.deleteFile(file); if (!api.active) return;
   if (target?.path === file.path) reset(); setHistory({...file, deleted_at: Date.now()}); await changed();
   return 'File deleted. Its tombstone and retained revisions are shown.';
  });}});
 }
 function restore(file: FileEntry, revision: FileRevision) {
  setConfirm({description: `Restore ${visibleText(file.path)} from revision ${revision.revision}? SHA-256: ${revision.hash}. Replace exactly ${file.revision}${file.deleted_at ? ' (tombstone)' : ''}. This creates a new owner revision.`, run: async () => {await task.run(async () => {
   const result = await api.restore(revision.revision, file.revision); if (!api.active) return;
   if (target?.path === file.path) reset(); setHistory({...file, revision: result.result_revision, deleted_at: null}); await changed();
   return 'File restored.';
  });}});
 }
 const download = (file: FileEntry, revision?: string) => void task.run(async () => {const blob = await api.fileDownload(file.path, revision); if (api.active) saveDownload(blob, file.path.split('/').pop()!);});
 const entries = files.data?.pages.flatMap(page => page.files) ?? [];
 const folders = new Set<string>(), items: FileEntry[] = [];
 for (const entry of entries) {
  const slash = entry.path.indexOf('/', prefix.length);
  if (slash === -1) items.push(entry);
  else folders.add(entry.path.slice(0, slash + 1));
 }
 if (sort === 'modified') items.sort((a, b) => b.modified_at - a.modified_at);
 const listed = items.find(file => file.path === selected);
 // A deep link can land past the first page of its folder.
 const exact = useQuery({queryKey: ['files','metadata',selected], enabled: !!selected && !listed && !!files.data,
  queryFn: ({signal}) => api.fileMetadata(selected!,signal), gcTime: 0});
 const current = listed ?? exact.data;
 const rowShortcut = (path: string) => ({
  onContextMenu: (event: React.MouseEvent) => {event.preventDefault(); setSharing(path);},
  onKeyDown: (event: React.KeyboardEvent) => {
   if (event.key.toLowerCase() === 's' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault(); setSharing(path);
   }
  },
 });
 const crumbs = prefix.split('/').slice(0, -1);
 const openFolder = (path: string) => {setHistory(undefined); setParams({prefix: path});};
 const openFile = (file: FileEntry) => {setHistory(undefined); setParams({prefix, file: file.path});};
 const shareButton = (path: string, primary = false) => <Button type="button" variant={primary && !sharing ? 'default' : 'ghost'}
  data-primary={primary && !sharing || undefined} disabled={task.busy} aria-label={'Share ' + visibleText(path)} title={'Share ' + visibleText(path)} onClick={() => setSharing(path)}>
  <Share2 size={16} />{primary && 'Share'}</Button>;
 return <>
  <div className="files-tools">
   <details ref={uploadPanel}><summary><Upload size={16} />Upload</summary>
    <form ref={uploadForm} id="file-upload" className="panel" onSubmit={upload}>
     <h2>{target ? 'Replace a file' : 'Upload a new file'}</h2><label htmlFor="upload-path">File path</label>
     <input id="upload-path" name="path" key={target?.path ?? prefix} defaultValue={target?.path ?? prefix} readOnly={!!target} required placeholder="/work/notes.txt" />
     <p id="file-precondition" className="hint">{target ? `Replace only revision ${target.revision}. Current SHA-256: ${target.hash}. The new bytes will be hashed before confirmation.` : 'Create only. An existing path will be rejected.'}</p>
     <label htmlFor="upload-bytes">File to upload</label><input ref={input} id="upload-bytes" name="bytes" type="file" required /><p className="hint">Up to 10 MiB. Downloads preserve bytes. Uploaded HTML stays inert.</p>
     <div className="actions"><Button variant="outline" disabled={task.busy}>Upload file</Button>{target && <Button type="button" variant="outline" disabled={task.busy} onClick={reset}>Upload a new file</Button>}</div>
    </form>
   </details>
   <details><summary><Folder size={16} />Go to folder</summary>
    <form id="file-filter" className="panel inline-form" onSubmit={event => {
     event.preventDefault(); const next = String(new FormData(event.currentTarget).get('prefix'));
     if (next === prefix) void files.refetch(); else openFolder(next);
    }}><div><label htmlFor="file-prefix">Folder prefix</label><input id="file-prefix" name="prefix" key={prefix} defaultValue={prefix} required /></div><Button variant="outline" disabled={task.busy}>Browse files</Button></form>
   </details>
  </div>
  <p id="notice" role="status" className={task.error ? 'warning' : 'management-notice'}>{task.error || task.message || (exact.error && visibleText(exact.error.message))}</p>
  <div className={'drive' + (current ? ' has-file' : '')}>
   <section className="file-browser" aria-label="Folders and files">
    <div className="folder-header">
     <div className="breadcrumbs">{crumbs.map((name, i) => <span key={i}>
      {i > 0 && <ChevronRight size={16} />}<button onClick={() => openFolder(crumbs.slice(0, i + 1).join('/') + '/')}><bdi>{i ? visibleText(name) : 'All files'}</bdi></button>
     </span>)}</div>
     {shareButton(prefix, !current)}
    </div>
    <div id="file-list">
     {files.isPending && <Skeleton />}{files.error && <p role="alert" className="warning">{visibleText(files.error.message)} <Button variant="outline" onClick={() => void files.refetch()}>Reload files</Button></p>}
     {entries.length > 0 && <div className="list-sort"><label htmlFor="sort-files">Sort by</label><select id="sort-files" value={sort} onChange={e => setSort(e.target.value)}><option value="name">Name</option><option value="modified">Modified</option></select></div>}
     {[...folders].map(folder => <div className="file-row" key={folder} {...rowShortcut(folder)}>
      <button className="open-file" aria-label={'Open ' + visibleText(folder)} onClick={() => openFolder(folder)}><Folder size={16} /><bdi>{visibleText(folder.slice(prefix.length, -1))}</bdi></button>
      {shareButton(folder)}
     </div>)}
     {items.map(file => <article className="file-row" key={file.path} {...rowShortcut(file.path)} aria-current={current === file ? 'true' : undefined}>
      <button className="open-file" aria-label={'Open ' + visibleText(file.path)} onClick={() => openFile(file)}>
       <FileText size={16} /><bdi>{visibleText(file.path.slice(prefix.length))}</bdi>
       {file.locked && <Lock size={16} aria-label="Locked" />}{file.shared && <Users size={16} aria-label="Shared" />}
       {file.deleted_at ? <Badge variant="secondary">Deleted</Badge> : <time title={stamp(file.modified_at)}>{new Date(file.modified_at).toLocaleDateString(undefined, {month:'short', day:'numeric'})}</time>}
      </button>{current !== file && shareButton(file.path)}
     </article>)}
     {files.data && !entries.length && <div className="empty"><Folder size={24} /><h2>{prefix === '/' ? 'No files yet' : 'This folder is empty.'}</h2>
      {prefix === '/' && <><p>Files your agents write appear here.</p><Button variant="outline" asChild><Link to="/agents">Connect an agent</Link></Button></>}
     </div>}
     {files.hasNextPage && <Button variant="outline" disabled={files.isFetchingNextPage} onClick={() => void files.fetchNextPage()}>More files</Button>}
    </div>
   </section>
   {current ? <article id="reader" key={current.path}>
    <div className="reader-heading">
     <Button className="file-back" variant="ghost" aria-label="Back to folder" onClick={() => openFolder(prefix)}><ArrowLeft size={16} /></Button>
     <h2><bdi>{visibleText(current.path.slice(prefix.length))}</bdi></h2>{shareButton(current.path, true)}
    </div>
    <div className="reader-content">
     <p>{current.deleted_at ? 'Deleted · ' + stamp(current.deleted_at) : <>Edited by <bdi>{current.author_kind === 'owner' ? 'Owner' : visibleText(current.agent_name ?? 'an agent')}</bdi> · {stamp(current.modified_at)}</>}</p>
     <FileContent key={current.revision + ':' + current.deleted_at} file={current} />
     <div className="actions">
      {!current.deleted_at && <><Button variant="outline" disabled={task.busy} onClick={() => download(current)}>Download file</Button>
       <Button variant="outline" disabled={task.busy} onClick={() => {
        setTarget({...current}); if (uploadPanel.current) uploadPanel.current.open = true;
        if (input.current) {input.current.value = ''; input.current.focus();}
       }}>Replace file</Button></>}
      <Button variant="outline" disabled={task.busy} onClick={() => setHistory({...current})}>Revisions and restore</Button>
      {!current.deleted_at && <Button variant="destructive" disabled={task.busy} onClick={() => remove(current)}>Delete file</Button>}
     </div>
     {history?.path === current.path && <History key={history.path + history.revision + history.deleted_at} file={history} busy={task.busy} restore={revision => restore(history, revision)} download={revision => download(history, revision)} />}
    </div>
   </article> : <div className="no-selection"><FileText size={24} /><p>Select a file to read it.</p></div>}
  </div>
  {sharing && <Share resource={sharing} close={() => {
   setSharing(undefined);
   if (params.has('share')) {const next=new URLSearchParams(params); next.delete('share'); setParams(next,{replace:true});}
  }} />}
  {confirm && <ConfirmDialog description={confirm.description} onCancel={() => setConfirm(undefined)} onConfirm={() => {const action = confirm.run; setConfirm(undefined); void action();}} />}
 </>;
}

function FileContent({file}: {file: FileEntry}) {
 const {api} = useSession(), [raw, setRaw] = useState(false);
 const text = /^text\/(plain|markdown)(;|$)/i.test(file.media_type ?? '');
 const content = useQuery({queryKey: ['file-content', file.revision], gcTime: 0, enabled: (raw || text) && !!file.hash,
  queryFn: async ({signal}) => {
   // Pin preview and raw bytes to the revision in the list, even after a concurrent write.
   const blob = await api.fileDownload(file.path, file.revision, signal);
   const bytes = new Uint8Array(await blob.arrayBuffer()); signal.throwIfAborted();
   if (await hash(bytes) !== file.hash) throw new Error('The file has changed. Browse the folder again.');
   return bytes;
  }});
 const limit = 1024 * 1024;
 const preview = useMemo(() => text && content.data ? visibleText(new TextDecoder().decode(content.data.subarray(0, limit))) : null, [text, content.data]);
 return <>
  {content.isLoading && <Skeleton />}
  {content.error && <p role="alert" className="warning">{visibleText(content.error.message)}</p>}
  {!raw && !file.deleted_at && (text ? content.data && <>
   <pre className="plain-text">{preview}</pre>
   {content.data.length > limit && <p>Download to see the rest.</p>}</> : <p className="no-preview">Download this file to open it.</p>)}
  <Button variant="ghost" aria-expanded={raw} onClick={() => setRaw(!raw)}>{raw ? 'Hide raw' : 'View raw'}</Button>
  {raw && <section aria-label="Raw file">
   <pre>{`Revision: ${file.revision}\n${file.length ?? 0} bytes · ${visibleText(file.media_type ?? 'content expired')}\nSHA-256: ${file.hash ?? 'content expired'}\nAuthor: ${author(file)}`}</pre>
   {content.data && <ByteReview bytes={content.data} />}
  </section>}
 </>;
}

function History({file, busy, restore, download}: {file: FileEntry; busy: boolean; restore: (revision: FileRevision) => void; download: (revision: string) => void}) {
 const {api} = useSession();
 const list = useInfiniteQuery({queryKey: ['revisions', file.path, file.revision, file.deleted_at], initialPageParam: null as string | null,
  queryFn: ({pageParam, signal}) => api.revisions(file.path, pageParam, signal), getNextPageParam: page => page.cursor ?? undefined});
 return <section id="file-history" className="panel"><h2>Revisions of {visibleText(file.path)}</h2><p>Current path precondition: {file.revision}{file.deleted_at ? ' (tombstone)' : ''}. Restore creates a new owner revision.</p>
  {list.isPending && <Skeleton />}{list.error && <p role="alert" className="warning">{visibleText(list.error.message)} <Button onClick={() => void list.refetch()}>Reload revisions</Button></p>}
  {list.data?.pages[0].revisions.length === 0 && <p>No retained content remains. The tombstone still keeps this path.</p>}
  {list.data?.pages.flatMap(page => page.revisions).map(revision => <section className="revision-card" key={revision.revision}><h3>{revision.revision}</h3>
   <pre>{`${revision.current ? 'Current revision' : 'Retained revision'} · ${stamp(revision.created_at)}\n${revision.length} bytes · ${visibleText(revision.media_type ?? '')}\nSHA-256: ${revision.hash}\nAuthor: ${author(revision)}\nRestore deadline: ${revision.restore_deadline ? stamp(revision.restore_deadline) : 'None while current'}`}</pre>
   <div className="actions"><Button variant="outline" disabled={busy} onClick={() => download(revision.revision)}>Download revision</Button>{!revision.current && <Button variant="outline" disabled={busy || (revision.restore_deadline !== null && revision.restore_deadline <= Date.now())} onClick={() => restore(revision)}>Restore revision</Button>}</div>
  </section>)}
  {list.hasNextPage && <Button variant="outline" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>More revisions</Button>}
 </section>;
}
