import { visibleText } from './review';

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
  prefix + ' ' + visibleText(line) + (line.endsWith('\n') ? '' : '\n  [no final newline]\n')).join('');
 return {unchanged: false, line: first+1, removed: display(oldLines.slice(first,end), '−'), added: display(newLines.slice(first,next), '+')} as const;
}
