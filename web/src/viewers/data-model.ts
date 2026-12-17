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
const numberText = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

// Align a column as numbers only when every filled cell is one.
export function numericColumns(rows: string[][], width: number) {
 return Array.from({length: width}, (_, column) => {
  let found = false;
  for (const row of rows) {
   const text = row[column]?.trim();
   if (!text) continue;
   if (!numberText.test(text)) return false;
   found = true;
  }
  return found;
 });
}

export function sortedRows(rows: string[][], sort: Sort) {
 if (!sort) return rows;
 const direction = sort.direction === 'ascending' ? 1 : -1;
 return rows.map(row => {
  const text = row[sort.column]?.trim() ?? '';
  const number = numberText.test(text) ? Number(text) : NaN;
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

// Compare sign, significant digits and exponent, so 1.0 and 1e2 still match
// 1 and 100, but 0.10000000000000000001 no longer displays as 0.1.
function decimal(text: string) {
 const [, sign, whole, fraction = '', exponent = '0'] = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text) ?? [];
 if (whole === undefined) return;
 const digits = (whole + fraction).replace(/^0+/, ''), significant = digits.replace(/0+$/, '');
 return significant ? sign + significant + 'e' + (Number(exponent) - fraction.length + digits.length - significant.length) : sign + '0';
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
 // Browsers with JSON source text access also catch inexact decimals and -0.
 const json: unknown = JSON.parse(text.replace(/^\uFEFF/, ''), (_key, value: unknown, context?: {source?: string}) => {
  if (typeof value === 'number' && context?.source !== undefined && decimal(context.source) !== decimal(String(value))) {
   throw new TypeError('Inexact number');
  }
  return value;
 });
 check(json, 0);
 return json;
}
