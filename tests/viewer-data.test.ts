import { describe, expect, it } from 'vitest';
import { childPath, parseTable, parseTree, sortedRows } from '../web/src/viewers/data-model';

describe('delimited text viewer', () => {
 it('reads quoted delimiters, embedded newlines, escaped quotes and a terminal empty field', () => {
  expect(parseTable('\uFEFFname,notes,qty\r\n"Lee, Sam","say ""hello""\r\nagain",\r\n', ',')).toEqual([
   ['name', 'notes', 'qty'], ['Lee, Sam', 'say "hello"\r\nagain', ''],
  ]);
 });
 it('supports TSV, blank lines, ragged rows, and a final row without a newline', () => {
  expect(parseTable('name\tcity\n\n"field\t2"\tChicago, IL\rReal\t', '\t')).toEqual([
   ['name', 'city'], [''], ['field\t2', 'Chicago, IL'], ['Real', ''],
  ]);
  expect(parseTable('', ',')).toEqual([]);
 });
 it('rejects truncated, misplaced, and unescaped quotes instead of silently losing data', () => {
  for (const source of ['x,"unclosed', 'a"quote,b', '"quoted"extra']) expect(() => parseTable(source, ',')).toThrow();
 });
 it('bounds columns, cells and individual fields before rendering a table', () => {
  expect(() => parseTable(','.repeat(1000), ',')).toThrow();
  expect(() => parseTable('\n'.repeat(200_000), ',')).toThrow();
  expect(() => parseTable('x'.repeat(100_000), ',')).toThrow();
 });
 it('sorts signed decimals, exponents, natural names and blanks stably without mutating the source', () => {
  const rows = [['10'], ['item12'], ['-5.2'], ['2'], ['item3'], ['-20'], [''], ['2.0'], ['1e2']];
  const ordered = (direction: 'ascending' | 'descending') => sortedRows(rows, {column: 0, direction}).flat();
  expect(ordered('ascending')).toEqual(['-20', '-5.2', '2', '2.0', '10', '1e2', 'item3', 'item12', '']);
  expect(ordered('descending')).toEqual(['item12', 'item3', '1e2', '10', '2', '2.0', '-5.2', '-20', '']);
  expect(sortedRows(rows, null)).toBe(rows);
  expect(rows[0]).toEqual(['10']);
 });
});

describe('JSON viewer', () => {
 it('accepts a UTF-8 BOM and untrusted object keys as ordinary data', () => {
  const tree = parseTree('\uFEFF{"__proto__": [{"name":"<img onerror=alert(1)>"}]}');
  expect(JSON.stringify(tree)).toBe('{"__proto__":[{"name":"<img onerror=alert(1)>"}]}');
 });
 it('falls back for truncated JSON, unsafe integer rounding, and unbounded expansion', () => {
  expect(() => parseTree('{"items":')).toThrow(SyntaxError);
  expect(() => parseTree('9007199254740993')).toThrow(TypeError);
  expect(() => parseTree('['.repeat(100) + ']'.repeat(100))).toThrow(RangeError);
  expect(() => parseTree(JSON.stringify(Array(10_000).fill('')))).toThrow(RangeError);
 });
 it('distinguishes array indices from numeric properties and quotes special keys', () => {
  expect(childPath(childPath(childPath('$', 'items'), 0), 'name')).toBe('$.items[0].name');
  expect(childPath('$', '0')).toBe('$["0"]');
  expect(childPath('$', 'first.name')).toBe('$["first.name"]');
  expect(childPath('$', 'a"\nb')).toBe('$["a\\"\\nb"]');
 });
});
