import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Search } from 'lucide-react';
// Use the matched compatibility builds: our Chromium lacks Map.getOrInsertComputed.
import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { Button } from '../components/ui/button';
import { hash } from '../lib/review';
import './pdf-reader.css';

GlobalWorkerOptions.workerSrc = workerUrl;
const assets = new URL('/assets/pdfjs/', location.origin).href;
const maxScanPages = 2000;
type Pdf = PDFDocumentProxy;
type Text = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;

function usePdf(bytes: Uint8Array): {pdf?: Pdf; error?: string} {
 const [result, setResult] = useState<{source: Uint8Array; pdf?: Pdf; error?: string}>();
 useEffect(() => {
  // pdf.js transfers its input to the worker. Keep the verified original for raw view and downloads.
  const task = getDocument({
   data: bytes.slice(), isEvalSupported: false, useWasm: false, enableXfa: false,
   cMapUrl: assets+'cmaps/', standardFontDataUrl: assets+'standard_fonts/', wasmUrl: assets+'wasm/',
   // Never label pages unchanged after silently dropping oversized images.
   stopAtErrors: true, maxImageSize: 32_000_000, canvasMaxAreaInBytes: 64_000_000,
  });
  void task.promise.then(pdf => {
   if (!task.destroyed) setResult({source: bytes, pdf});
  }, () => {
   if (!task.destroyed) setResult({source: bytes, error: 'Cannot open this PDF. It may be damaged or password protected.'});
  });
  return () => {void task.destroy(); TextLayer.cleanup();};
 }, [bytes]);
 return result?.source === bytes ? result : {};
}

// Render at a bounded resolution independent of the PDF's declared page size.
async function paint(page: PDFPageProxy, width: number, density: number, signal: AbortSignal) {
 signal.throwIfAborted();
 const viewport = page.getViewport({scale: width / page.getViewport({scale: 1}).width});
 const scale = Math.min(density, 4096 / viewport.height, 2048 / viewport.width);
 const canvas = document.createElement('canvas');
 canvas.width = Math.max(1, Math.round(viewport.width * scale));
 canvas.height = Math.max(1, Math.round(viewport.height * scale));
 const task = page.render({canvas, viewport, transform: [scale,0,0,scale,0,0]});
 const cancel = () => task.cancel();
 signal.addEventListener('abort', cancel, {once: true});
 try {await task.promise;} finally {signal.removeEventListener('abort', cancel);}
 return {canvas, viewport};
}

function pageText(content: Text) {
 return content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? ' ' : '') : '').join('');
}

type Match = {start: number; end: number};
function highlight(layer: TextLayer, content: Text, match: Match) {
 // Search can cross font runs or line endings. Retain pdf.js's positioned spans.
 let offset = 0, index = 0;
 const resets: (() => void)[] = [];
 for (const item of content.items) {
  if (!('str' in item)) continue;
  const span = layer.textDivs[index++];
  if (!span || offset >= match.end) break;
  const text = item.str, start = Math.max(0, match.start - offset), end = Math.min(text.length, match.end - offset);
  if (end > start) {
   const mark = document.createElement('mark');
   mark.dataset.current = 'true';
   mark.textContent = text.slice(start, end);
   span.replaceChildren(text.slice(0, start), mark, text.slice(end));
   if (!resets.length) mark.scrollIntoView({block: 'nearest', inline: 'nearest'});
   resets.push(() => {span.textContent = text;});
  }
  offset += text.length + (item.hasEOL ? 1 : 0);
 }
 return () => resets.forEach(reset => reset());
}

function Page({pdf, number, thumbnail, match}: {pdf: Pdf; number: number; thumbnail?: boolean; match?: Match}) {
 const frame = useRef<HTMLDivElement>(null);
 const [text, setText] = useState<{layer: TextLayer; content: Text}>();
 const [width, setWidth] = useState(thumbnail ? 72 : 0);
 useEffect(() => {
  if (thumbnail) return;
  const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
  observer.observe(frame.current!);
  return () => observer.disconnect();
 }, [thumbnail]);
 useEffect(() => {
  if (!width) return;
  const container = frame.current!, controller = new AbortController(), {signal} = controller;
  let layer: TextLayer | undefined, page: PDFPageProxy | undefined;
  async function show() {
   page = await pdf.getPage(number);
   const {canvas, viewport} = await paint(page, width, 2, signal);
   signal.throwIfAborted();
   container.replaceChildren(canvas);
   if (thumbnail) return;
   const content = await page.getTextContent();
   signal.throwIfAborted();
   const overlay = document.createElement('div');
   overlay.className = 'textLayer';
   overlay.style.setProperty('--total-scale-factor', String(viewport.scale * page.userUnit));
   container.append(overlay);
   layer = new TextLayer({textContentSource: content, viewport, container: overlay});
   await layer.render();
   if (!signal.aborted) setText({layer, content});
  }
  void show().catch(() => {
   if (!signal.aborted) container.textContent = thumbnail ? '—' : 'Cannot display this page.';
  });
  return () => {
   controller.abort();
   layer?.cancel();
   page?.cleanup();
   container.replaceChildren();
   setText(undefined);
  };
 }, [pdf, number, width, thumbnail]);
 useEffect(() => {
  if (text && match) return highlight(text.layer, text.content, match);
 }, [text, match]);
 return <div ref={frame} className={thumbnail ? 'pdf-thumb' : 'pdf-page'} />;
}

function useFind(pdf: Pdf, term: string) {
 const [pages, setPages] = useState<string[]>(), [error, setError] = useState('');
 const indexing = !!term && !pages && !error;
 useEffect(() => {
  if (!indexing) return;
  let cancelled = false;
  async function scan() {
   const data = [];
   let size = 0;
   if (pdf.numPages > maxScanPages) throw new Error();
   for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    if (cancelled) return;
    const text = pageText(await page.getTextContent());
    if (cancelled) return;
    if ((size += text.length) > 10 * 1024 * 1024) throw new Error();
    data.push(text);
   }
   setPages(data);
  }
  void scan().catch(() => {if (!cancelled) setError('Cannot search this document. Download to search it locally.');});
  return () => {cancelled = true;};
 }, [pdf, indexing]);
 // Store counts, not a DOM node or even a JS object for every hit in the document.
 const results = useMemo(() => {
  if (!term || !pages) return;
  const query = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const counts = pages.map(text => {
   let count = 0;
   while (query.test(text)) count++;
   return count;
  });
  return {counts, total: counts.reduce((a, b) => a+b, 0), query, pages};
 }, [pages, term]);
 return {results, error: term && error, indexing};
}

function Document({pdf}: {pdf: Pdf}) {
 const [term, setTerm] = useState('');
 const {results, error, indexing} = useFind(pdf, term.trim());
 const [{number, hit}, go] = useState({number: 1, hit: 0});
 const thumbs = useRef<HTMLDivElement>(null);
 const start = 1 + Math.floor((number - 1) / 10) * 10;
 const total = results?.total ?? 0;
 const offset = results?.counts.slice(0, number - 1).reduce((a,b) => a+b, 0) ?? 0;
 const current = results?.counts[number-1] ? offset+hit+1 : 0;
 useEffect(() => {
  if (results?.total) go({number: results.counts.findIndex(Boolean)+1, hit: 0});
 }, [results]);
 useEffect(() => {
  const strip = thumbs.current!, thumb = strip.querySelector<HTMLElement>('[aria-current]');
  if (!thumb) return;
  const x = thumb.offsetLeft - (strip.clientWidth-thumb.offsetWidth)/2;
  const y = thumb.offsetTop - (strip.clientHeight-thumb.offsetHeight)/2;
  strip.scrollTo(x, y);
 }, [number]);
 const match = useMemo(() => {
  if (!results || !current) return;
  let index = 0;
  for (const found of results.pages[number-1].matchAll(results.query)) {
   if (index++ === hit) return {start: found.index, end: found.index + found[0].length};
  }
 }, [results, current, number, hit]);
 function move(direction: -1 | 1) {
  if (!results || !total) return;
  // On a page with no hits, step to the closest hit in the requested direction.
  const next = current ? current - 1 + direction : direction === 1 ? offset : offset - 1;
  let target = (next + total) % total;
  for (const [i, count] of results.counts.entries()) {
   if (target < count) return go({number: i+1, hit: target});
   target -= count;
  }
 }
 return <section aria-label="PDF document" className="pdf-viewer">
  <div className="pdf-toolbar">
   <div className="pdf-find">
    <Search size={16} />
    <input type="search" aria-label="Find in document" placeholder="Find in document" maxLength={256} value={term}
     onChange={e => setTerm(e.target.value)}
     onKeyDown={e => {if (e.key === 'Enter') {e.preventDefault(); move(e.shiftKey ? -1 : 1);}}} />
    <span className="pdf-find-count" role="status">{indexing ? 'Finding…' : results ? current+' of '+total : ''}</span>
    <Button variant="ghost" aria-label="Previous match" disabled={!total} onClick={() => move(-1)}><ChevronUp size={16} /></Button>
    <Button variant="ghost" aria-label="Next match" disabled={!total} onClick={() => move(1)}><ChevronDown size={16} /></Button>
   </div>
   <div className="pdf-pagination">
    <Button variant="ghost" aria-label="Previous page" disabled={number === 1} onClick={() => go({number: number-1, hit: 0})}><ChevronLeft size={16}/></Button>
    <span>Page {number} of {pdf.numPages}</span>
    <Button variant="ghost" aria-label="Next page" disabled={number === pdf.numPages} onClick={() => go({number: number+1, hit: 0})}><ChevronRight size={16}/></Button>
   </div>
  </div>
  {error && <p role="alert">{error}</p>}
  <div className="pdf-pages">
   <div className="pdf-thumbnails" ref={thumbs} role="group" aria-label="Page thumbnails">
    {Array.from({length: Math.min(10, pdf.numPages-start+1)}, (_, i) => start+i).map(n =>
     <button key={n} aria-label={'Page '+n} aria-current={number === n ? 'page' : undefined} onClick={() => go({number: n, hit: 0})}>
      <Page pdf={pdf} number={n} thumbnail />{n}
     </button>)}
   </div>
   <div className="pdf-paper" key={number}><Page pdf={pdf} number={number} match={match}/></div>
  </div>
 </section>;
}

export function PdfViewer({bytes}: {bytes: Uint8Array}) {
 const {pdf, error} = usePdf(bytes);
 if (error) return <p role="alert">{error}</p>;
 return pdf ? <Document key={pdf.loadingTask.docId} pdf={pdf}/> : <p role="status">Opening PDF…</p>;
}

// Text alone misses scanned pages and graphics. Compare page boxes, extracted text
// and a fixed-resolution rendering, releasing each page before advancing.
async function fingerprint(pdf: Pdf, number: number, signal: AbortSignal) {
 const page = await pdf.getPage(number);
 try {
  const {canvas} = await paint(page, 1024, 1, signal);
  signal.throwIfAborted();
  const image = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
  const pixels = await hash(new Uint8Array(image.data.buffer));
  return JSON.stringify([page.view, page.rotate, page.userUnit, pixels, pageText(await page.getTextContent())]);
 } finally {page.cleanup();}
}

function Changes({left, right, from, to}: {left: Pdf; right: Pdf; from: string; to: string}) {
 const [statuses, setStatuses] = useState<string[]>(), [failed, setFailed] = useState(false);
 const [selected, select] = useState(1);
 const strip = useRef<HTMLDivElement>(null);
 const count = Math.max(left.numPages, right.numPages);
 useEffect(() => {
  const bar = strip.current, button = bar?.querySelector<HTMLElement>('[aria-current]');
  if (bar && button) bar.scrollLeft = button.offsetLeft - (bar.clientWidth-button.offsetWidth)/2;
 }, [statuses, selected]);
 useEffect(() => {
  if (count > maxScanPages) return;
  const controller = new AbortController(), {signal} = controller;
  async function compare() {
   const pages = [];
   for (let n = 1; n <= count; n++) {
    signal.throwIfAborted();
    if (n > left.numPages) pages.push('Added');
    else if (n > right.numPages) pages.push('Removed');
    else {
     const [a,b] = await Promise.all([fingerprint(left, n, signal), fingerprint(right, n, signal)]);
     pages.push(a === b ? 'Unchanged' : 'Changed');
    }
   }
   signal.throwIfAborted();
   select(pages.findIndex(status => status !== 'Unchanged')+1 || 1);
   setStatuses(pages);
  }
  void compare().catch(() => {if (!signal.aborted) setFailed(true);});
  return () => controller.abort();
 }, [count, left, right]);
 if (failed || count > maxScanPages) return <p role="alert">Cannot compare these PDFs. Download both versions to review them.</p>;
 if (!statuses) return <p role="status">Comparing {count} pages…</p>;
 const changed = statuses.flatMap((status, index) => status === 'Unchanged' ? [] : [index+1]);
 return <section className="pdf-comparison" aria-label="PDF comparison">
  <div className="pdf-toolbar">
   <strong className="pdf-summary">{changed.length > 12 ? changed.length+' of '+count+' pages changed'
    : changed.length ? 'Changed pages: '+changed.join(', ')+' of '+count : 'All '+count+' pages unchanged'}</strong>
   {!!changed.length && <Button variant="outline" onClick={() => select(changed.find(n => n > selected) ?? changed[0])}>Next changed page</Button>}
  </div>
  <div className="pdf-statuses" ref={strip} role="group" aria-label="Compare pages">
   {statuses.map((status, i) => <button key={i} aria-label={'Page '+(i+1)+', '+status}
    aria-current={selected === i+1 ? 'page' : undefined} onClick={() => select(i+1)}>{i+1} · {status}</button>)}
  </div>
  <div className="pdf-pair">
   {[left, right].map((pdf, i) => <figure key={i}><figcaption>{i ? to : from} · Page {selected}</figcaption>
    {selected <= pdf.numPages ? <Page pdf={pdf} number={selected}/> : <p>No page</p>}</figure>)}
  </div>
 </section>;
}

export function PdfComparison({before, after, from, to}: {before: Uint8Array; after: Uint8Array; from: string; to: string}) {
 const a = usePdf(before), b = usePdf(after);
 if (a.error || b.error) return <p role="alert">{a.error || b.error}</p>;
 return a.pdf && b.pdf ? <Changes key={a.pdf.loadingTask.docId + ':' + b.pdf.loadingTask.docId} left={a.pdf} right={b.pdf} from={from} to={to}/> : <p role="status">Opening PDFs…</p>;
}
