import { lazy, useMemo, useState } from 'react';
import { Check, Download, RotateCcw } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import type { FileEntry, FileRevision } from '../lib/api';
import { delta, format, previewLimit, useFileBytes } from '../lib/file-preview';
import { unified } from '../lib/history-diff';
import { stamp } from '../lib/management';
import { visibleText } from '../lib/review';
import { ImageComparison } from './image';

const PdfComparison = lazy(() => import('./pdf').then(module => ({default: module.PdfComparison})));
const label = (r: FileRevision) => 'v' + r.version;
const when = (time: number) => new Date(time).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});

function TextDiff({before, after}: {before: Uint8Array; after: Uint8Array}) {
 const lines = useMemo(() => unified(before, after), [before, after]);
 if (!lines) return <p>This change is too large or isn’t UTF-8. Download the versions to compare them.</p>;
 if (!lines.length) return <p>These versions have identical content.</p>;
 return <div className="line-diff" role="region" aria-label="Unified diff">
  {lines.map((line, i) => <div key={i} className={'diff-line ' + line.kind}>
   <span>{line.old}</span><span>{line.next}</span><span>{line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ''}</span>
   <code>{line.pieces.map((piece, j) => piece.marked ? <mark key={j}>{piece.text}</mark> : piece.text)}
    {line.noNewline && <em> [no final newline]</em>}</code>
  </div>)}
 </div>;
}

function Comparison({file, left, right}: {file: FileEntry; left: FileRevision; right: FileRevision}) {
 const kind = format(file);
 const large = kind !== 'pdf' && kind !== 'image' && Math.max(left.length!, right.length!) > previewLimit;
 const fetch = kind !== 'binary' && !large;
 const a = useFileBytes(file.path, fetch ? left : undefined), b = useFileBytes(file.path, fetch ? right : undefined);
 if (!fetch) return <p>{large ? 'Text comparison exceeds 1 MiB. ' : ''}Download each version to compare the originals.</p>;
 const error = a.error || b.error;
 if (error) return <p role="alert" className="warning">{visibleText(error.message)}</p>;
 if (!a.data || !b.data) return <div className="skeleton" aria-label="Loading comparison" />;
 const props = {before: a.data, after: b.data, from: label(left), to: label(right)};
 if (kind === 'image') return <ImageComparison path={file.path} {...props} />;
 if (kind === 'pdf') return <PdfComparison {...props} />;
 return <TextDiff {...props} />;
}

export default function Versions({file, revisions, more, busy, modal, restore, download}: {
 file: FileEntry; revisions: FileRevision[]; more?: () => void; busy: boolean; modal: boolean;
 restore: (source: FileRevision) => void; download: (revision: string) => void;
}) {
 const [selected, setSelected] = useState<string>(), [base, setBase] = useState<string>();
 const index = Math.max(0, revisions.findIndex(r => r.revision === selected));
 const version = revisions[index];
 if (!version) return <p>No retained content remains. The tombstone still keeps this path.</p>;
 const other = revisions.find(r => r.revision === base) ?? revisions[index + 1] ?? revisions[index - 1];
 const deadline = version.restore_deadline;
 return <section id="file-history" aria-label="Version history">
  <div className="history-heading">
   <h3>Versions</h3>
   <Button disabled={busy || !!version.current || (deadline !== null && deadline <= Date.now())}
    data-primary={!modal || undefined} variant={modal ? 'outline' : 'default'} onClick={() => restore(version)}>
    <RotateCcw size={16} />Restore this version
   </Button>
  </div>
  {file.deleted_at && <p>Deleted (tombstone). Restore creates a new owner version.</p>}
  <div className="timeline">
   {revisions.map((r, i) => <button className="version-row" key={r.revision} aria-pressed={r === version} onClick={() => {
    setSelected(r.revision); setBase(undefined);
    if (i === revisions.length - 1) more?.();
   }}>
    <strong>{label(r)}</strong>
    <bdi>{r.author_kind === 'owner' ? 'Owner' : visibleText(r.agent_name || 'Agent')}</bdi>
    <span className="version-state">
     {!!r.current && <Badge variant="secondary"><Check size={12} />Current</Badge>}
     {!!r.restored && <Badge variant="secondary"><RotateCcw size={12} />Restored</Badge>}
    </span>
    <time dateTime={new Date(r.published_at).toISOString()} title={stamp(r.published_at)}>{when(r.published_at)}</time>
    <span>{delta(r.delta)}</span>
   </button>)}
   {more && <Button variant="ghost" onClick={more}>More versions</Button>}
  </div>
  <div className="compare-tools">
   <strong>{label(version)}</strong>
   {other && <><label htmlFor="compare">Compare with</label>
    <select id="compare" value={other.revision} onChange={e => setBase(e.target.value)}>
     {revisions.filter(r => r !== version).map(r => <option value={r.revision} key={r.revision}>{label(r)}</option>)}
    </select></>}
   <Button variant="ghost" title="Download revision" aria-label="Download revision" disabled={busy} onClick={() => download(version.revision)}><Download size={16} /></Button>
  </div>
  {other ? <Comparison key={other.revision + version.revision} file={file} left={other} right={version} /> : <p>This is the only retained version.</p>}
  {deadline !== null && <p className="deadline">{deadline > Date.now() ?
   <>Restorable until <time dateTime={new Date(deadline).toISOString()} title={stamp(deadline)}>{when(deadline)}</time></> :
   'No longer restorable.'}</p>}
 </section>;
}
