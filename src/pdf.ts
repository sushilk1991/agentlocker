import { bounded } from './security';

// Best effort only. Limit total decoded work across streams, including malformed
// files and tiny Flate streams with extreme expansion ratios.
const maxDecoded = 1024 * 1024, maxText = 192 * 1024;
const latin = new TextDecoder('latin1');
const bigEndian = new TextDecoder('utf-16be');

async function inflate(input: Uint8Array, limit: number) {
 // A large single write can allocate all expanded output before the first read.
 let offset = 0;
 const source = new ReadableStream<Uint8Array<ArrayBuffer>>({pull(controller) {
  if (offset === input.length) return controller.close();
  const part = input.slice(offset, offset + 2048);
  offset += part.length;
  controller.enqueue(part);
 }});
 return bounded(source.pipeThrough(new DecompressionStream('deflate')), limit);
}

type CMap = {width: number; glyphs: Map<number, string>};
function unicodeMap(source: string): CMap {
 const glyphs = new Map<number, string>();
 let width = 0, budget = 8192;
 // Chromium and other exporters use one mapping per line. Support explicit
 // bfchar entries and sequential bfrange entries, never unbounded ranges.
 for (const [, first, last, value] of source.matchAll(/^[ \t]*<([\da-f]{2,4})>\s*(?:<([\da-f]{2,4})>[ \t]*)?<([\da-f]{4})>[ \t]*$/gim)) {
  width = first.length / 2;
  const start = parseInt(first, 16), end = last ? parseInt(last, 16) : start;
  for (let i = start; i <= end && budget > 0; i++, budget--) glyphs.set(i, String.fromCharCode(parseInt(value, 16) + i - start));
  if (!budget) break;
 }
 return {width, glyphs};
}

function decodeText(raw: string, map?: CMap) {
 if (map?.width === 1 || map?.width === 2) {
  let out = '';
  for (let i = 0; i < raw.length; i += map.width) {
   const code = map.width === 1 ? raw.charCodeAt(i) : raw.charCodeAt(i) * 256 + raw.charCodeAt(i + 1);
   out += map.glyphs.get(code) ?? ' ';
  }
  return out;
 }
 if (raw.startsWith('\xfe\xff') || raw.startsWith('\0')) return bigEndian.decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
 if (raw.startsWith('\xff\xfe')) return new TextDecoder('utf-16le').decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
 return raw;
}

function literal(source: string, at: number) {
 let depth = 1, raw = '', start = at;
 const escaped: Record<string, string> = {n:'\n', r:'\r', t:'\t', b:'\b', f:'\f'};
 while (at < source.length) {
  const ch = source[at++];
  if (ch === '(') depth++;
  if (ch === ')' && --depth === 0) return {raw: raw + source.slice(start, at - 1), at};
  if (ch !== '\\') continue;
  raw += source.slice(start, at - 1);
  if (at === source.length) break;
  const next = source[at++];
  if (next === '\n' || next === '\r') {
   if (next === '\r' && source[at] === '\n') at++;
  } else if (/[0-7]/.test(next)) {
   const octal = at - 1;
   while (at < octal + 3 && /[0-7]/.test(source[at])) at++;
   raw += String.fromCharCode(parseInt(source.slice(octal, at), 8) & 255);
  } else raw += escaped[next] ?? next;
  start = at;
 }
 return {raw, at};
}

function pageText(source: string, fonts: Map<string, CMap>) {
 let inText = false, font: CMap | undefined, pending = '', out = '';
 const tokens = /%[^\r\n]*|<<|[<(]|\/[\w.+-]+|[^\s<>()\[\]%/]+|\S/g;
 for (let token; (token = tokens.exec(source)) && out.length < maxText;) {
  const op = token[0];
  if (op.startsWith('%')) continue;
  if (op === 'BI') break; // Never interpret inline image bytes as text.
  if (op === '(') {
   const value = literal(source, tokens.lastIndex); tokens.lastIndex = value.at;
   if (inText) pending += decodeText(value.raw, font);
  } else if (op === '<') {
   const end = source.indexOf('>', tokens.lastIndex);
   if (end < 0) break;
   const hex = source.slice(tokens.lastIndex, end).replace(/\s/g, ''); tokens.lastIndex = end + 1;
   if (inText && /^[\da-f]+$/i.test(hex)) pending += decodeText((hex.length % 2 ? hex + '0' : hex)
    .replace(/../g, pair => String.fromCharCode(parseInt(pair, 16))), font);
  } else if (op === 'BT' || op === 'ET') {
   inText = op === 'BT'; pending = '';
  } else if (inText) {
   if (op.startsWith('/')) font = fonts.get(op.slice(1));
   else if (op === 'Tj' || op === 'TJ' || op === "'" || op === '"') {out += pending + ' '; pending = '';}
   else if (pending && Number(op) <= -200) pending += ' ';
   else if (op !== ']' && !Number.isFinite(Number(op))) pending = '';
  }
 }
 return out;
}

export async function pdfText(data: Uint8Array): Promise<string> {
 if (!latin.decode(data.subarray(0, 5)).startsWith('%PDF-')) return '';
 // Latin-1 preserves stream offsets (one code unit per input byte).
 const file = latin.decode(data);
 if (/\/Encrypt\b/.test(file)) return '';
 const streams = new Map<string, {input: Uint8Array; compressed: boolean}>();
 const resources = new Map<string, string>(), maps = new Map<string, string>();
 const contents = new Set<string>();
 let budget = maxDecoded, objects = 0;
 const header = /\b(\d{1,10})\s+\d{1,5}\s+obj\b/g;
 for (let obj; (obj = header.exec(file)) && objects++ < 4096 && streams.size < 128;) {
  const end = file.indexOf('endobj', header.lastIndex);
  if (end < 0) break;
  const start = header.lastIndex, body = file.slice(start, Math.min(end, start + 16384));
  header.lastIndex = end + 6;
  const marker = /\bstream[ \t]*\r?\n/.exec(body);
  const dict = body.slice(0, marker?.index);
  const unicode = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(dict);
  if (unicode) maps.set(obj[1], unicode[1]);
  for (const [, name, ref] of dict.matchAll(/\/([\w.+-]{1,64})\s+(\d+)\s+\d+\s+R/g)) {
   if (resources.size < 1024) resources.set(name, ref);
  }
  const page = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(dict);
  if (page) for (const [, ref] of page[1].matchAll(/(\d{1,10})\s+\d+\s+R/g)) if (contents.size < 4096) contents.add(ref);
  if (!marker || /\/(?:Image|Metadata|EmbeddedFile|ObjStm|XRef|Length1)\b/.test(dict)) continue;
  const offset = start + marker.index + marker[0].length;
  let stop = offset + file.slice(offset, end).lastIndexOf('endstream');
  if (stop < offset) continue;
  const length = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dict);
  // An indirect length leaves a separator before endstream. A trailing LF
  // would otherwise invalidate a complete Flate stream.
  if (length) stop = Math.min(stop, offset + Number(length[1]));
  else if (file[stop - 1] === '\n') stop -= file[stop - 2] === '\r' ? 2 : 1;
  const input = data.subarray(offset, stop);
  const compressed = /\/Filter\s*(?:\/FlateDecode\b|\[\s*\/FlateDecode\s*\])/.test(dict);
  if (!compressed && /\/Filter\b/.test(dict)) continue;
  streams.set(obj[1], {input, compressed});
 }
 // Pages can precede or follow their resources. Decode each referenced stream once.
 const mapIds = new Set(maps.values()), tables = new Map<string, CMap>(), pages: string[] = [];
 for (const [id, {input, compressed}] of streams) {
  if (input.length > budget || (contents.size && !contents.has(id) && !mapIds.has(id))) continue;
  try {
   const decoded = compressed ? await inflate(input, budget) : input;
   budget -= decoded.length;
   if (!mapIds.has(id)) pages.push(latin.decode(decoded));
   else if (tables.size < 32) tables.set(id, unicodeMap(latin.decode(decoded)));
  } catch {break;} // Bad compression or exhausted expansion budget.
 }
 const fonts = new Map<string, CMap>();
 for (const [name, id] of resources) {
  const cmap = tables.get(maps.get(id) ?? '');
  if (cmap) fonts.set(name, cmap);
 }
 let text = '';
 for (const source of pages) {
  text += pageText(source, fonts);
  if (text.length >= maxText) break;
 }
 const out = new Uint8Array(maxText);
 const {written} = new TextEncoder().encodeInto(text.replace(/[\p{Cc}\s]+/gu, ' ').trim(), out);
 return new TextDecoder().decode(out.subarray(0, written));
}
