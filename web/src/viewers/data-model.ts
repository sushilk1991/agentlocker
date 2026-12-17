// The byte cap alone still allows a million empty fields. Bound both the
// in-memory grid and the sticky header before falling back to plain text.
export function parseTable(source: string, delimiter: ',' | '\t') {
 const records: string[][] = [];
 let i = source.startsWith('\uFEFF') ? 1 : 0, cells = 0;
 while (i < source.length) {
  const row: string[] = [];
  for (;;) {
   if (++cells > 100_000 || row.length >= 512) throw new RangeError('Table too large');
   if (source[i] === '"') {
    const start = ++i;
    while (i < source.length) {
     if (source[i] !== '"') i++;
     else if (source[i + 1] === '"') i += 2;
     else break;
    }
    if (i === source.length) throw new SyntaxError('Unclosed quote');
    row.push(source.slice(start, i++).replaceAll('""', '"'));
   } else {
    const start = i;
    while (i < source.length && source[i] !== delimiter && source[i] !== '\n' && source[i] !== '\r') {
     if (source[i] === '"') throw new SyntaxError('Unexpected quote');
     i++;
    }
    row.push(source.slice(start, i));
   }
   if (row[row.length - 1].length > 32_768) throw new RangeError('Field too large');
   if (i === source.length) break;
   const separator = source[i++];
   if (separator === delimiter) continue;
   if (separator !== '\r' && separator !== '\n') throw new SyntaxError('Unexpected text after quote');
   if (separator === '\r' && source[i] === '\n') i++;
   break;
  }
  records.push(row);
 }
 return records;
}

export type Sort = {column: number; direction: 'ascending' | 'descending'} | null;
const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});

export function sortedRows(rows: string[][], sort: Sort) {
 if (!sort) return rows;
 const direction = sort.direction === 'ascending' ? 1 : -1;
 return rows.map(row => {
  const text = row[sort.column]?.trim() ?? '';
  const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : NaN;
  return {row, text, number};
 }).sort((a, b) => {
  if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
  const an = Number.isFinite(a.number), bn = Number.isFinite(b.number);
  if (an !== bn) return an ? -direction : direction;
  return direction * (an ? a.number - b.number : collator.compare(a.text, b.text));
 }).map(entry => entry.row);
}

export function childPath(path: string, key: number | string) {
 if (typeof key === 'string' && /^[a-z_$][\w$]*$/i.test(key)) return path + '.' + key;
 return path + '[' + JSON.stringify(key) + ']';
}

// The byte limit still allows hundreds of thousands of nodes. Bound the
// "Expand all" render and avoid wrapped megabyte-sized strings in one row.
export function parseTree(text: string): unknown {
 let remaining = 2000;
 function check(value: unknown, depth: number) {
  if (--remaining < 0 || depth > 48 || (typeof value === 'string' && value.length > 32_768)) throw new RangeError();
  if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
   throw new TypeError('Unsafe number');
  }
  if (value && typeof value === 'object') {
   if (Array.isArray(value) && value.length > remaining) throw new RangeError();
   for (const [key, child] of Object.entries(value)) {
    if (key.length > 4096) throw new RangeError();
    check(child, depth + 1);
   }
  }
 }
 const json: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
 check(json, 0);
 return json;
}
