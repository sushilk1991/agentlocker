import { useRef, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, FileText, Folder, Lock, Share2, Upload, Users } from 'lucide-react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import type { DraftContext } from '../components/shell';
import { Share } from '../components/share';
import { Reader } from '../viewers/reader';
import type { FileEntry, FileRevision } from '../lib/api';
import { useSession } from '../lib/session';
import { hash, visibleText } from '../lib/review';
import { saveDownload, stamp, useOwnerTask } from '../lib/management';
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
 const {edit, setEdit} = useOutletContext<DraftContext>();
 const [target, setTarget] = useState<FileEntry>();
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
    reset(); await changed(); return 'File saved.';
   };
   if (target) setConfirm({description: `Replace ${visibleText(path)} at exactly revision ${target.revision}? Current SHA-256: ${target.hash}. New file: ${bytes.length} bytes. New SHA-256: ${digest}`, run: async () => {await task.run(work);}});
   else return work();
  });
 }
 function remove(file: FileEntry) {
  setConfirm({description: `Delete ${visibleText(file.path)} at exactly revision ${file.revision}? SHA-256: ${file.hash}. Retained content can be restored until its deadline.`, run: async () => {await task.run(async () => {
   await api.deleteFile(file); if (!api.active) return;
   if (target?.path === file.path) reset();
   await changed();
   return 'File deleted. Open Versions to restore it.';
  });}});
 }
 function restore(file: FileEntry, revision: FileRevision) {
  void task.run(async () => {
   await api.restore(revision.revision, file.revision);
   if (!api.active) return;
   if (target?.path === file.path) reset();
   await changed(); return 'File restored.';
  });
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
 // A deep link can land past the first page of its folder. Until the exact
 // entry loads, keep an active editor mounted on its snapshot.
 const exact = useQuery({queryKey: ['files','metadata',selected], enabled: !!selected && !listed && !!files.data,
  queryFn: ({signal}) => api.fileMetadata(selected!,signal), gcTime: 0});
 const current = listed ?? exact.data ?? (edit?.file.path === selected ? edit.file : undefined);
 const rowShortcut = (path: string) => ({
  onContextMenu: (event: React.MouseEvent) => {event.preventDefault(); setSharing(path);},
  onKeyDown: (event: React.KeyboardEvent) => {
   if (!event.repeat && !event.nativeEvent.isComposing && event.key.toLowerCase() === 's' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault(); setSharing(path);
   }
  },
 });
 const crumbs = prefix.split('/').slice(0, -1);
 function navigate(next: {prefix: string; file?: string}) {
  if (next.file === selected && next.prefix === prefix) return;
  if (!edit || edit.file.path !== selected || next.file === edit.file.path) {setParams(next); return;}
  setConfirm({description: 'Discard your Markdown draft and leave the editor?', run: async () => {
   setEdit(undefined); setParams(next);
  }});
 }
 const openFolder = (path: string) => navigate({prefix: path});
 const openFile = (file: FileEntry) => navigate({prefix, file: file.path});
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
   {current ? <Reader key={current.path} file={current} task={task}
    draft={edit?.file.path === current.path ? edit.buffer : undefined}
    edit={text => {
     if (text === undefined) {setEdit(active => active === edit ? undefined : active); return;}
     const start = () => setEdit({file: current, buffer: {current: {base: current.revision, original: text, text}}});
     if (!edit) start();
     else setConfirm({description: 'Discard your previous Markdown draft?', run: async () => start()});
    }} modal={!!sharing || !!confirm}
    back={() => openFolder(prefix)} share={() => setSharing(current.path)}
    download={revision => download(current, revision ?? current.revision)} remove={() => remove(current)}
    refresh={changed} restore={source => restore(current, source)}
    replace={() => {
     setTarget({...current}); if (uploadPanel.current) uploadPanel.current.open = true;
     if (input.current) {input.current.value = ''; input.current.focus();}
    }} /> : <div className="no-selection"><FileText size={24} /><p>Select a file to read it.</p></div>}
  </div>
  {sharing && <Share resource={sharing} close={() => {
   setSharing(undefined);
   if (params.has('share')) {const next=new URLSearchParams(params); next.delete('share'); setParams(next,{replace:true});}
  }} />}
  {confirm && <ConfirmDialog description={confirm.description} onCancel={() => setConfirm(undefined)} onConfirm={() => {const action = confirm.run; setConfirm(undefined); void action();}} />}
 </>;
}
