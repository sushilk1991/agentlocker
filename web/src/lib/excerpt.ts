// Where a one-line excerpt should start so the first highlight stays in view.
// Open at a word boundary when one is near. Scripts without spaces keep the
// character cut, but never split a surrogate pair.
export function excerptStart(text: string, first: number, lead = 24) {
 let offset = Math.max(0, first - lead);
 if (offset === 0) return 0;
 const boundary = text.slice(offset - 1, first).search(/\s\S/u);
 if (boundary >= 0) return offset + boundary;
 if (/[\uDC00-\uDFFF]/.test(text[offset])) offset--;
 return offset;
}
