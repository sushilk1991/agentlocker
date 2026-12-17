import { expect, it } from 'vitest';
import { unified } from '../web/src/lib/history-diff';
import { bytes } from '../src/security';

it('isolates changed words in multiple hunks and distinguishes line endings', () => {
 const middle = 'same\n'.repeat(20);
 const rows = unified(bytes('Before launch\r\n' + middle + 'End'), bytes('After launch\n' + middle + 'End\n'))!;
 expect(rows.map(r => r.kind)).toEqual(['removed','added','same','same','same','gap','same','same','same','removed','added']);
 expect(rows[0].pieces.filter(p => p.marked).map(p => p.text)).toEqual(['Before','\\u000d']);
 expect(rows[1].pieces[0]).toEqual({text: 'After', marked: true});
 expect(rows.at(-2)).toMatchObject({old: 22, noNewline: true});
 expect(rows.at(-1)).toMatchObject({next: 22, noNewline: false});
});

it('exposes control, direction, tag, filler, BOM and variation selectors, even on unchanged lines', () => {
 const hidden = '\ufeff\u0000\u0007\u202e\u{e0041}\u3164\ufe0f\u{e0100}';
 const rows = unified(bytes(hidden + '\n\\u202e'), bytes(hidden + '\n\u202e'))!;
 expect(rows[0].pieces[0].text).toBe('\\ufeff\\u0000\\u0007\\u202e\\u{e0041}\\u3164\\ufe0f\\u{e0100}');
 expect(rows.slice(1).map(r => r.kind)).toEqual(['removed','added']);
 expect(rows[2].pieces[0]).toMatchObject({text: '\\u202e', marked: true});
});
