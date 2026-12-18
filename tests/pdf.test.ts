import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { pdfText } from '../src/pdf';

function stream(source: string, filter = '', properties = '') {
 const bytes = filter === '/FlateDecode' ? deflateSync(Buffer.from(source, 'latin1')).toString('latin1') : source;
 return `<< /Length ${bytes.length} ${filter ? '/Filter ' + filter : ''} ${properties} >>\nstream\n${bytes}\nendstream`;
}

// Real single-page PDF, including its cross-reference table and byte lengths.
function pdf(content: string, extra: string[] = [], encrypted = false) {
 const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
  '<< /Type /Page /Parent 2 0 R /Contents [4 0 R] /MediaBox [0 0 640 480] /Resources << /Font << /F1 5 0 R >> >> >>',
  content, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica ' + (extra.length ? '/ToUnicode 6 0 R' : '') + ' >>',
  ...extra,
 ];
 let file = '%PDF-1.4\n', offsets = '0000000000 65535 f \n';
 for (const [i, body] of objects.entries()) {
  offsets += file.length.toString().padStart(10, '0') + ' 00000 n \n';
  file += `${i + 1} 0 obj\n${body}\nendobj\n`;
 }
 const size = objects.length + 1;
 return Buffer.from(file + `xref\n0 ${size}\n${offsets}trailer\n<< /Size ${size} /Root 1 0 R ${encrypted ? '/Encrypt 7 0 R' : ''} >>\nstartxref\n${file.length}\n%%EOF`, 'latin1');
}

describe('Worker PDF text extraction', () => {
 it('reads escaped and nested literals, text arrays, hex and UTF-16 text operators', async () => {
  const file = pdf(stream(String.raw`BT /F1 12 Tf (Plan \(v2\) (draft) \101) Tj [(Mar) 10 (ket) -250 (research)] TJ
   <43 61 66 E9> ' 2 4 <FEFF65E5672C> " ET`));
  expect(await pdfText(file)).toBe('Plan (v2) (draft) A Market research Café 日本');
 });
 it('uses Flate page data and ToUnicode mappings for embedded glyphs', async () => {
  const cmap = `begincmap
1 beginbfchar
<0001> <0052>
endbfchar
1 beginbfrange
<0002> <0004> <0061>
endbfrange
endcmap`;
  const file = pdf(stream('BT /F1 12 Tf <0001000200030004> Tj ET', '/FlateDecode'), [stream(cmap, '/FlateDecode')]);
  expect(await pdfText(file)).toBe('Rabc');
 });
 it('accepts a compressed stream with an indirect length and escaped line break', async () => {
  const source = 'BT (Week\\\r\nly) Tj ET';
  const data = stream(source, '/FlateDecode').replace(/\/Length \d+/, '/Length 7 0 R');
  const file = pdf(data, [stream(''), String(deflateSync(source).length)]);
  expect(await pdfText(file)).toBe('Weekly');
 });
 it('ignores comments, discarded strings, inline images, unrelated streams and document metadata', async () => {
  const file = pdf(stream('% BT (comment) Tj ET\n(ignored) BT /F1 12 Tf (visible) Tj ET BI ID BT (pixels) Tj ET EI'),
   [stream(''), stream('BT (metadata) Tj ET', '', '/Type /Metadata'), stream('BT (old content) Tj ET')]);
  expect(await pdfText(file)).toBe('visible');
 });
 it('returns no text for unsupported, encrypted, corrupt, or non-PDF bytes', async () => {
  const source = 'BT (unavailable) Tj ET';
  for (const file of [Buffer.from(source), pdf(stream(source), [], true), pdf(stream(source, '/LZWDecode')),
   pdf(stream(source, '', '/Filter /FlateDecode')), pdf(stream('BT (truncated Tj ET')), pdf(stream(source, '', '/Subtype /Image'))]) {
   expect(await pdfText(file)).toBe('');
  }
 });
 it('stops excessive inflation and truncates ordinary text at a UTF-8 boundary', async () => {
  expect(await pdfText(pdf(stream('BT (' + 'a'.repeat(2 ** 21) + ') Tj ET', '/FlateDecode')))).toBe('');
  const text = await pdfText(pdf(stream('BT (x' + 'é'.repeat(100000) + ') Tj ET', '/FlateDecode')));
  expect(Buffer.byteLength(text)).toBe(192 * 1024 - 1);
  expect(text.endsWith('é')).toBe(true);
 });
});
