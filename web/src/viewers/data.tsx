import { useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight, Copy, Waypoints } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/ui/button';
import { reveal } from '../lib/review-diff';
import { useSession } from '../lib/session';
import { childPath, numericColumns, parseTable, parseTree, sortedRows, type Sort } from './data-model';
import './data.css';

function fallback(error: unknown) {
 if (error instanceof TypeError) return 'A number cannot be displayed exactly.';
 return error instanceof RangeError ? 'Too large for an interactive preview.' : 'Could not parse this file.';
}

function RawData({message, text}: {message: string; text: string}) {
 return <><p>{message} Showing raw text.</p><pre className="data-raw">{reveal(text)}</pre></>;
}

export function CsvViewer({text, tsv}: {text: string; tsv: boolean}) {
 const [sort, setSort] = useState<Sort>(null), [page, setPage] = useState(0);
 const scroll = useRef<HTMLDivElement>(null);
 const data = useMemo(() => {
  try {
   const [head = [], ...rows] = parseTable(text, tsv ? '\t' : ',');
   const width = rows.reduce((n, row) => Math.max(n, row.length), head.length);
   return {head: Array.from({length: width}, (_, i) => head[i] || 'Column ' + (i + 1)), rows};
  } catch (error) {return fallback(error);}
 }, [text, tsv]);
 const rows = useMemo(() => typeof data === 'string' ? [] : sortedRows(data.rows, sort), [data, sort]);
 const numeric = useMemo(() => typeof data === 'string' ? [] : numericColumns(data.rows, data.head.length), [data]);
 if (typeof data === 'string') return <RawData text={text} message={data} />;
 if (!data.head.length) return <p>This table is empty.</p>;
 const perPage = Math.min(100, Math.floor(3000 / data.head.length)), first = page * perPage;
 function showPage(next: number) {
  if (scroll.current) scroll.current.scrollTop = 0;
  setPage(next);
 }
 function toggle(column: number) {
  showPage(0);
  setSort(sort?.column !== column ? {column, direction: 'ascending'} :
   sort.direction === 'ascending' ? {column, direction: 'descending'} : null);
 }
 return <div className="csv-viewer">
  <div className="data-toolbar">
   <p aria-live="polite">{rows.length > perPage && (first + 1) + '–' + Math.min(first + perPage, rows.length) + ' of '}
    {rows.length} {rows.length === 1 ? 'row' : 'rows'} · {data.head.length} {data.head.length === 1 ? 'column' : 'columns'}</p>
   {rows.length > perPage && <>
    <Button variant="ghost" disabled={!page} onClick={() => showPage(page - 1)}>Previous</Button>
    <Button variant="ghost" disabled={first + perPage >= rows.length} onClick={() => showPage(page + 1)}>Next</Button>
   </>}
  </div>
  <div className="csv-scroll" ref={scroll} tabIndex={0} role="region" aria-label="Table preview">
   <table className="csv-table">
    <thead><tr>{data.head.map((name, column) => {
     const order = sort?.column === column ? sort.direction : 'none';
     const Icon = order === 'ascending' ? ArrowUp : order === 'descending' ? ArrowDown : ArrowUpDown;
     return <th key={column} scope="col" aria-sort={order} className={numeric[column] ? 'numeric' : undefined}><button onClick={() => toggle(column)}>
      <bdi>{reveal(name)}</bdi><Icon size={14} aria-hidden /></button></th>;
    })}</tr></thead>
    <tbody key={page}>{rows.slice(first, first + perPage).map((row, index) => <tr key={index}>
     {data.head.map((_, column) => <td key={column} className={numeric[column] ? 'numeric' : undefined}><bdi>{reveal((row[column] ?? '').replaceAll('\r\n', '\n'))}</bdi></td>)}
    </tr>)}</tbody>
   </table>
  </div>
 </div>;
}

export function JsonViewer({text}: {text: string}) {
 const [expanded, setExpanded] = useState({levels: 2, key: 0});
 const tree = useMemo(() => {
  try {return {root: parseTree(text)};}
  catch (error) {return fallback(error);}
 }, [text]);
 if (typeof tree === 'string') return <RawData text={text} message={tree} />;
 return <div className="json-viewer">
  <div className="data-toolbar">
   <Button variant="ghost" onClick={() => setExpanded({levels: Infinity, key: expanded.key + 1})}>Expand all</Button>
   <Button variant="ghost" onClick={() => setExpanded({levels: 0, key: expanded.key + 1})}>Collapse all</Button>
  </div>
  <ul className="json-tree">
   <JsonNode key={expanded.key} label="$" value={tree.root} path="$" levels={expanded.levels} />
  </ul>
 </div>;
}

function JsonNode({label, value, path, levels}: {label: string; value: unknown; path: string; levels: number}) {
 const {api} = useSession();
 const [open, setOpen] = useState(levels > 0);
 const children = value !== null && typeof value === 'object' ? Object.entries(value) : null;
 const array = Array.isArray(value);
 const key = reveal(label);
 async function copy(kind: 'path' | 'value') {
  try {
   await navigator.clipboard.writeText(kind === 'path' ? path : typeof value === 'string' ? value : JSON.stringify(value, null, 2));
   if (api.active) toast.success(kind === 'path' ? 'Path copied.' : 'Value copied.');
  } catch {if (api.active) toast.error('Clipboard unavailable.');}
 }
 return <li>
  <div className="json-row" tabIndex={-1}>
   {children?.length ? <button className="json-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
    {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}<bdi>{key}</bdi>
   </button> : <bdi className="json-key">{key}</bdi>}
   <span className="json-colon">:</span>
   {children ? <span className="json-count">{array ? '[' + children.length + ']' : '{' + children.length + '}'}</span>
    : <bdi className={'json-' + (value === null ? 'null' : typeof value)}>{reveal(JSON.stringify(value))}</bdi>}
   <div className="json-actions">
    <button title="Copy path" aria-label="Copy path" onClick={() => void copy('path')}><Waypoints size={16} /></button>
    <button title="Copy value" aria-label="Copy value" onClick={() => void copy('value')}><Copy size={16} /></button>
   </div>
  </div>
  {open && !!children?.length && <ul>{children.map(([name, child]) => <JsonNode key={name}
   label={array ? '[' + name + ']' : JSON.stringify(name)} path={childPath(path, array ? Number(name) : name)}
   value={child} levels={levels - 1} />)}</ul>}
 </li>;
}
