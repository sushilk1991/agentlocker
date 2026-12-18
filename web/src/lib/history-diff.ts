import { diffLines, diffWordsWithSpace } from 'diff';
import { reveal } from './review-diff';

interface Piece {text: string; marked?: boolean}
export interface Line {
 old?: number; next?: number; kind: 'added' | 'removed' | 'same' | 'gap';
 pieces: Piece[]; noNewline?: boolean;
}

const show = (value: string) => reveal(value).replaceAll('\t', '\\t');

function words(old: string, next: string) {
 if (old.length + next.length > 8192) return;
 const edits = diffWordsWithSpace(old, next, {maxEditLength: 128});
 if (!edits) return;
 const side = (added: boolean) => edits.filter(e => !(added ? e.removed : e.added))
  .map(e => ({text: show(e.value), marked: e.added || e.removed}));
 return [side(false), side(true)];
}

// Compare original strings first. Comparing escaped text would hide a change
// from a literal backslash sequence to a real direction override.
export function unified(before: Uint8Array, after: Uint8Array) {
 const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
 let a: string, b: string;
 try {a = decoder.decode(before); b = decoder.decode(after);} catch {return;}
 if (a === b) return [];
 // Bound both the search and DOM work for adversarial, unrelated files.
 // jsdiff tokenizes before checking its timeout. Avoid allocating millions
 // of empty line tokens for a file made almost entirely of newlines.
 let lineCount = 0;
 for (const source of [a,b]) {
  for (let i = 0; i < source.length; i++) if (source[i] === '\n' && ++lineCount > 100_000) return;
 }
 const changes = diffLines(a, b, {maxEditLength: 1500, timeout: 100});
 if (!changes) return;
 const rows: Line[] = [];
 let old = 1, next = 1, budget = 128;
 for (let index = 0; index < changes.length; index++) {
  const change = changes[index], kind = change.added ? 'added' : change.removed ? 'removed' : 'same';
  const lines = change.value.split(/(?<=\n)/);
  const pair = change.removed && changes[index+1]?.added ? changes[index+1].value.split(/(?<=\n)/) : [];
  const additions: Piece[][] = [];
  const append = (line: string, type: Line['kind'], pieces?: Piece[]) => {
   rows.push({kind: type, old: type === 'added' ? undefined : old++, next: type === 'removed' ? undefined : next++,
    pieces: pieces ?? [{text: show(line.replace(/\n$/, ''))}], noNewline: !line.endsWith('\n')});
  };
  if (kind !== 'same' && lines.length + pair.length + rows.length > 3000) return;
  for (let i = 0; i < lines.length; i++) {
   if (kind === 'same' && i === 3 && lines.length > 7) {
    const skip = lines.length - 6;
    rows.push({kind: 'gap', pieces: [{text: skip + ' unchanged lines'}]});
    old += skip; next += skip; i += skip;
   }
   const match = pair[i] !== undefined && budget-- > 0 ? words(lines[i].replace(/\n$/, ''), pair[i].replace(/\n$/, '')) : undefined;
   if (match) additions[i] = match[1];
   append(lines[i], kind, match?.[0]);
  }
  if (pair.length) {
   pair.forEach((line, i) => append(line, 'added', additions[i]));
   index++;
  }
 }
 return rows;
}
