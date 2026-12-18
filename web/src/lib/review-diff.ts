import { visibleText } from './review';

// The diff is the primary review view, so every character that renders as nothing
// must appear as a code. Tag characters can spell hidden ASCII instructions, and
// selectors or fillers can make two different lines look identical.
const invisible = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;
export const reveal = (text: string) => visibleText(text).replace(invisible, c => {
 const code = c.codePointAt(0)!;
 return code > 0xffff ? '\\u{' + code.toString(16) + '}' : '\\u' + code.toString(16).padStart(4, '0');
});

// One contiguous hunk keeps work linear, including on repeated or hostile lines.
// Preserve line endings so a final newline or a CRLF change stays visible.
export function reviewDiff(before: Uint8Array, after: Uint8Array) {
 const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
 let a: string, b: string;
 try { a = decoder.decode(before); b = decoder.decode(after); } catch { return; }
 if (a.includes('\0') || b.includes('\0')) return;
 if (a === b) return {unchanged: true} as const;
 const oldLines = a.split(/(?<=\n)/), newLines = b.split(/(?<=\n)/);
 let first = 0, end = oldLines.length, next = newLines.length;
 while (first < end && first < next && oldLines[first] === newLines[first]) first++;
 while (first < end && first < next && oldLines[end-1] === newLines[next-1]) { end--; next--; }
 const display = (lines: string[], prefix: string) => lines.map(line =>
  prefix + ' ' + reveal(line) + (line.endsWith('\n') ? '' : '\n  [no final newline]\n')).join('');
 return {unchanged: false, line: first+1, removed: display(oldLines.slice(first,end), '−'), added: display(newLines.slice(first,next), '+')} as const;
}
