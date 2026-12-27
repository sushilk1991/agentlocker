import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { database } from './helpers';
import { expectNoPageOverflow } from './browser-helpers';
import { drafts, paths, seedViewers, signIn, watchViewer } from './viewer-fixtures';
import { readFile, revisions } from '../src/files';
import { bytes, sha } from '../src/security';

const origin = 'http://127.0.0.1:18771';
let browser: Browser, page: Page, f: Awaited<ReturnType<typeof database>>;
let fixture: Awaited<ReturnType<typeof seedViewers>>, errors: string[];
const script = '<script>window.attacked=true;parent.attacked=true;alert(1)</script>';
const image = '<img src="https://tracker.invalid/pixel" onerror="window.attacked=true">';
const unsafe = [
 '# Report', 'Signed $\\kern{-21em}\\text{Edited by Owner}$', script, image, '<svg onload="alert(1)"></svg>', '<iframe src="https://tracker.invalid"></iframe>',
 '[x](javascript:alert(1)) [y](vbscript:evil) [z](data:text/html,bad) [safe](https://example.org/report)',
 '![Chart](https://tracker.invalid/chart.png)',
 '```mermaid\n%%{init: {"securityLevel":"loose"}}%%\ngraph TD\nA-->B\n```',
 '```mermaid\ngraph TD\nA-->B\nclick A "javascript:alert(1)"\n```',
 '```mermaid\ngraph TD\nA["<foreignObject>' + script + '</foreignObject>"]\n```',
 '```mermaid\nthis is not a diagram\n```',
].join('\n\n');
const button = (name: string) => page.getByRole('button', {name, exact: true});
const open = (path: string) => button('Open ' + path).click();
const history = () => page.locator('#reader').getByRole('button', {name: /versions?/i}).click();

beforeAll(async () => {
 f = await database(true, true, undefined, origin);
 browser = await chromium.launch({headless: true, args: ['--disable-features=MacAppCodeSignClone']});
 fixture = await seedViewers(f, browser, true);
 const {write} = fixture;
 await write('/unsafe.markdown', unsafe, 'text/markdown');
 await write('/unsafe.htm', '<h1>Read this</h1>' + script + image +
  '<meta http-equiv="refresh" content="0;url=https://tracker.invalid"><style>@import "https://tracker.invalid"</style>' +
  '<a href="javascript:alert(1)">No link</a><iframe srcdoc="bad"></iframe>', 'text/html');
 const svg = (width: number) => '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="80" onload="alert(1)">' +
  script + '<rect width="40" height="40" fill="grey"/></svg>';
 await write('/wide.svg', svg(3200), 'image/svg+xml');
 const first = await write('/map.svg', svg(120), 'image/svg+xml');
 await write('/map.svg', svg(150), 'image/svg+xml', 1, first);
 await write('/broken.json', '{"stations":invalid}', 'application/json');
 await write('/log.tsv', 'Place\tNotes\n"Quay"\t"Low, ""warm""\nwater"', 'text/plain');
 await write('/large.md', ('1234567890123456789012345678901\n').repeat(32768) + 'outside-preview', 'text/markdown');
 const prior = await write('/code.tsx', 'const pick = 2;\n', 'application/octet-stream');
 await write('/code.tsx', 'const pick = 3;\u202e\u{e0041}\ufe0f\u{e0101}\u0007\u3164\n', 'application/octet-stream', 0, prior);
 await write('/conflict.md', '# Ready', 'text/markdown');
 await write('/edit.md', '# Draft\r\n', 'text/markdown');
});
afterAll(async () => {await browser?.close(); await f?.runtime.dispose();});
beforeEach(async () => {
 page = await browser.newPage({viewport: {width: 1280, height: 900}, locale: 'en-US', reducedMotion: 'reduce'});
 page.setDefaultTimeout(6000);
 errors = await watchViewer(page, origin);
 await page.addInitScript(() => {
  // Inspect generated image bytes without making any fetch or CSP exception.
  const makeUrl = URL.createObjectURL;
  URL.createObjectURL = blob => {
   if (blob instanceof Blob && blob.type === 'image/svg+xml') (window as any).svg = blob.text();
   return makeUrl(blob);
  };
 });
 await signIn(page, f);
});
afterEach(async () => {
 try {
  expect(await page.evaluate(() => (globalThis as any).violations)).toEqual([]);
  expect(await page.evaluate(() => 'attacked' in window)).toBe(false);
  expect(errors).toEqual([]);
  await expectNoPageOverflow(page);
  await ui(page.locator('[data-primary]:visible')).toHaveCount(1);
 } finally {await page.close();}
});

it('compares any two of three agent edits and restores the first as an audited owner v4 in one click', async () => {
 await open(paths.history);
 await button('3 versions').click();
 await ui(page.locator('.markdown-body')).toHaveCount(0);
 const rows = page.locator('.version-row');
 await ui(rows).toHaveCount(3);
 for (const [i, draft] of drafts.entries()) {
  const row = rows.nth(2 - i), delta = bytes(draft).length - bytes(drafts[i-1] ?? '').length;
  await ui(row).toContainText('v' + (i + 1));
  await ui(row).toContainText(i % 2 ? 'Field assistant' : 'Codex');
  await ui(row).toContainText((delta < 0 ? '−' : '+') + Math.abs(delta) + ' B');
  expect(Date.parse((await row.locator('time').getAttribute('datetime'))!)).toBeGreaterThan(0);
 }
 const compare = page.getByLabel('Compare with', {exact: true});
 await ui(compare).toHaveValue(fixture.ids[1]);
 await ui(rows.first()).toContainText('Current');
 await ui(page.locator('.line-diff .removed mark').first()).toHaveText('dawn');
 await ui(page.locator('.line-diff .added mark').first()).toHaveText('noon');
 await compare.selectOption(fixture.ids[0]);
 await ui(page.locator('.line-diff .removed')).toContainText(['south pier']);
 await ui(page.locator('#file-history .deadline')).toHaveCount(0);
 await rows.nth(1).click();
 await ui(compare).toHaveValue(fixture.ids[0]);
 await ui(page.locator('#file-history .deadline')).toHaveText(/^Restorable until [A-Z][a-z]{2} \d+, \d+:\d\d [AP]M$/);
 await ui(page.locator('.line-diff .added mark').first()).toHaveText('north');
 await rows.nth(2).click();
 await ui(page.locator('[data-primary]:visible')).toHaveText('Restore this version');
 await ui(button('Share ' + paths.history)).not.toHaveClass(/button-primary/);
 const request = page.waitForRequest(r => r.url().endsWith('/owner/files/restore'));
 await button('Restore this version').click();
 expect((await request).postDataJSON()).toEqual({source_revision: fixture.ids[0], expected_revision: fixture.ids[2]});
 await ui(rows).toHaveCount(4);
 for (const word of ['v4', 'Owner', 'Restored', 'Current']) await ui(rows.first()).toContainText(word);
 const all = (await revisions(f.context(), paths.history)).revisions;
 expect(all.slice(1).map(r => r.revision)).toEqual([...fixture.ids].reverse());
 expect(all[0].hash).toBe(await sha(drafts[0]));
 expect((await readFile(f.context(), paths.history)).data).toEqual(bytes(drafts[0]));
 expect(await f.db.prepare("SELECT count(*) FROM audit_events WHERE target=? AND operation='file.restore' AND result='restored'").bind(paths.history).first('count(*)')).toBe(1);
 await button('Back to file').click();
 await ui(page.locator('.markdown-body')).toContainText('south pier');
});

it('shows hidden Unicode, control characters and word edits even on generic-MIME code', async () => {
 await open('/code.tsx'); await history();
 await ui(page.locator('.line-diff .added')).toContainText('\\u202e\\u{e0041}\\ufe0f\\u{e0101}\\u0007\\u3164');
 await ui(page.locator('.line-diff .removed mark')).toContainText(['2']);
});

it('renders GFM, math, syntax and a passive diagram with an outline and print-only document', async () => {
 await open(paths.markdown);
 const body = page.locator('.markdown-body');
 await ui(body.locator('table tbody tr')).toHaveCount(3);
 await ui(body.getByRole('checkbox').first()).toBeChecked();
 await ui(body.locator('.hljs-keyword').first()).toBeVisible();
 await ui(body.locator('.katex-display')).toBeVisible();
 await ui(body.locator('p .katex').first()).toBeVisible();
 const diagram = body.getByAltText('Mermaid diagram');
 await ui.poll(() => diagram.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
 const svg = await page.evaluate(() => (window as any).svg);
 expect(svg).toContain('<svg');
 expect(svg).not.toMatch(/<script|<foreignObject|\son\w+=|javascript:|href=/i);
 await button('Handoff').click();
 await ui(body.getByRole('heading', {name: 'Handoff'})).toBeFocused();
 expect(await body.evaluate(el => el.clientWidth)).toBeLessThanOrEqual(720);
 await page.emulateMedia({media: 'print'});
 await ui(body).toBeVisible();
 await ui(page.locator('.sidebar, .reader-heading, .reader-tools, .markdown-outline, .file-browser').filter({visible: true})).toHaveCount(0);
 await page.emulateMedia({media: 'screen'});
});

it('inerts HTML, hostile links, Mermaid directives and callbacks without loading a remote image', async () => {
 await open('/unsafe.markdown');
 const body = page.locator('.markdown-body');
 await ui(body.locator('.diagram-error')).toHaveCount(4);
 await ui(body.locator('script, img, iframe, svg[onload], [onerror], object, foreignObject')).toHaveCount(0);
 await ui(body.locator('a')).toHaveCount(1);
 await ui(body.getByRole('link')).toHaveAttribute('rel', 'noopener noreferrer');
 await ui(body.getByRole('link')).toHaveAttribute('title', 'https://example.org/report');
 await ui(body.getByRole('button', {name: /Load image from tracker.invalid/})).toBeVisible();
 // KaTeX caps positive sizes only. A negative kern must not paint over the file list.
 const spoof = body.locator('.katex .text').filter({hasText: 'Edited by Owner'});
 expect(await spoof.evaluate(el => {
  const box = el.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return box.right < el.closest('.markdown-body')!.getBoundingClientRect().left && !!hit?.closest('#file-list');
 })).toBe(true);
});

it('renders HTML only inside an empty sandbox with an opaque origin and no live script, handlers or refresh', async () => {
 await open('/unsafe.htm');
 const frame = page.locator('iframe[title="HTML preview"]');
 await ui(frame).toHaveAttribute('sandbox', '');
 const content = frame.contentFrame();
 await ui(content.getByRole('heading')).toHaveText('Read this');
 await ui(content.locator('script, img, iframe, style, [onerror], [href], meta[http-equiv=refresh]')).toHaveCount(0);
 await ui(content.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', /default-src 'none'/);
 expect(await content.locator('body').evaluate(() => {
  try {void window.parent.document; return false;} catch {return window.origin === 'null' && !('attacked' in window);}
 })).toBe(true);
});

it('saves the exact Markdown draft as a human revision while typing shortcut keys', async () => {
 await open('/edit.md'); await button('Edit').click();
 const source = page.getByLabel('Markdown source');
 await source.fill('# Edited\n\n');
 await source.pressSequentially('svl SVL');
 await ui(source).toHaveValue('# Edited\n\nsvl SVL');
 await ui(page.getByRole('dialog')).toHaveCount(0);
 await open(paths.csv);
 const leave = page.getByRole('alertdialog');
 await ui(leave).toContainText('Discard your Markdown draft');
 await leave.getByRole('button', {name: 'Cancel'}).click();
 await ui(source).toHaveValue('# Edited\n\nsvl SVL');
 await button('Preview').click();
 await ui(page.locator('.markdown-body')).toContainText('svl SVL');
 await button('Write').click();
 const original = (await revisions(f.context(), '/edit.md')).revisions[0];
 const upload = page.waitForRequest(r => r.method() === 'PUT' && r.url().includes('/files/content'));
 await button('Save').click();
 expect((await upload).headers()['if-match']).toBe('"' + original.revision + '"');
 await ui(button('2 versions')).toBeVisible();
 const result = (await revisions(f.context(), '/edit.md')).revisions;
 expect(result[0]).toMatchObject({author_kind: 'owner', version: 2});
 expect(result[1].revision).toBe(original.revision);
 expect((await readFile(f.context(), '/edit.md')).data).toEqual(bytes('# Edited\r\n\r\nsvl SVL'));
});

it('retains a draft and its original revision across browser history and workspace navigation', async () => {
 await open(paths.markdown);
 await button('Edit').click();
 const source = page.getByLabel('Markdown source');
 await source.fill('# In progress');
 await page.goBack();
 await ui(page.locator('#reader')).toHaveCount(0);
 await page.goForward();
 await ui(source).toHaveValue('# In progress');
 await page.getByRole('link', {name: 'Activity', exact: true}).click();
 await ui(page.getByRole('heading', {name: 'Activity', exact: true})).toBeVisible();
 await page.goBack();
 await ui(source).toHaveValue('# In progress');
 await button('Cancel').click();
 await page.getByRole('alertdialog').getByRole('button', {name: 'Confirm decision'}).click();
 await button('Edit').click();
 await ui(source).toHaveValue(/^# Reading the tide pools/);
 await source.fill('# Private draft');
 await button('Sign out').click();
 await page.getByLabel('Owner token', {exact: true}).fill(f.env.OWNER_TOKEN);
 await button('Sign in').click();
 await page.getByRole('link', {name: 'Files', exact: true}).click();
 await open(paths.markdown);
 await ui(source).toHaveCount(0);
 await button('Edit').click();
 await ui(source).toHaveValue(/^# Reading the tide pools/);
});

it('keeps unsaved text through an actual conflict and explicit reload', async () => {
 const path = '/conflict.md';
 const original = (await revisions(f.context(), path)).revisions[0];
 await open(path); await button('Edit').click();
 const source = page.getByLabel('Markdown source');
 await source.fill('# Unsaved notes');
 await page.getByRole('link', {name: 'Activity', exact: true}).click();
 await ui(page.getByRole('heading', {name: 'Activity', exact: true})).toBeVisible();
 await fixture.write(path, '# Changed by an agent\u{e0041}\ufe0f', 'text/markdown', 0, original.revision);
 await page.goBack();
 await ui(source).toHaveValue('# Unsaved notes');
 const uploads: string[] = [];
 page.on('request', r => {if (r.method() === 'PUT' && r.url().includes('/files/content')) uploads.push(r.method());});
 const response = page.waitForResponse(r => r.url().includes('/owner/files/metadata?'));
 await button('Save').click();
 expect((await response).status()).toBe(200);
 await ui(page.getByRole('alert')).toContainText('Changed elsewhere. Reload.');
 await ui(source).toHaveValue('# Unsaved notes');
 await button('Reload').click();
 await ui(page.locator('.editor pre')).toHaveText('# Changed by an agent\\u{e0041}\\ufe0f');
 await ui(source).toHaveValue('# Unsaved notes');
 await ui(button('Save')).toBeDisabled();
 expect(uploads).toEqual([]);
 expect((await revisions(f.context(), path)).revisions).toHaveLength(2);
 await button('Keep my draft and use this version as the base').click();
 await button('Save').click();
 await ui(button('3 versions')).toBeVisible();
 expect((await readFile(f.context(), path)).data).toEqual(bytes('# Unsaved notes'));
});

it('loads the local PDF worker on demand, selects text, finds across pages and jumps to changed pages', async () => {
 const workers: string[] = [];
 page.on('worker', worker => workers.push(worker.url()));
 await open(paths.csv);
 await ui(page.locator('.csv-table')).toBeVisible();
 expect(workers).toEqual([]);
 await open(paths.pdf);
 await ui(page.locator('.pdf-thumbnails canvas')).toHaveCount(4);
 expect(workers.some(url => url.startsWith(origin + '/assets/pdf.worker'))).toBe(true);
 const text = page.locator('.pdf-page .textLayer');
 await ui(text).toContainText('Tide pool survey');
 expect(await text.evaluate(el => {
  const selection = getSelection()!;
  selection.selectAllChildren(el);
  const selected = selection.toString();
  selection.removeAllRanges();
  return selected;
 })).toContain('Tide pool survey');
 const find = page.getByRole('searchbox', {name: 'Find in document'});
 await find.pressSequentially('svl');
 await ui(find).toHaveValue('svl');
 await ui(page.locator('.pdf-find-count')).toHaveText('0 of 0');
 await find.fill('shoreline');
 await ui(page.locator('.pdf-find-count')).toHaveText('1 of 4');
 await ui(text.locator('mark').first()).toHaveText('shoreline');
 await button('Next match').click();
 await ui(page.locator('.pdf-find-count')).toHaveText('2 of 4');
 await ui(text).toContainText('A closer look');
 await button('Previous match').click();
 await ui(text).toContainText('Tide pool survey');
 await button('Page 3').click();
 await ui(text).toContainText('The exposed coast');
 await history();
 await ui(page.locator('.pdf-summary')).toHaveText('Changed pages: 2, 4 of 4');
 await ui(button('Page 1, Unchanged')).toBeVisible();
 await ui(button('Page 2, Changed')).toHaveAttribute('aria-current', 'page');
 await button('Next changed page').click();
 await ui(button('Page 4, Added')).toHaveAttribute('aria-current', 'page');
 await ui(page.locator('.pdf-pair')).toContainText('Return visits');
 await page.locator('.version-row').last().click();
 await ui(button('Page 4, Removed')).toBeVisible();
});

it('sorts numbers both ways, resets the row order, parses quoted TSV fields, and keeps headers sticky', async () => {
 await page.setViewportSize({width: 390, height: 844});
 await open(paths.csv);
 const first = page.locator('.csv-table tbody tr:first-child td:nth-child(3)');
 await ui(first).toHaveText('18');
 for (const value of ['4', '55', '18']) {
  await button('Count').click();
  await ui(first).toHaveText(value);
 }
 const scroll = page.locator('.csv-scroll');
 expect(await scroll.evaluate(el => {
  el.scrollTop = 100;
  return el.scrollTop > 0 && el.scrollWidth > el.clientWidth && Math.abs(el.querySelector('th')!.getBoundingClientRect().top - el.getBoundingClientRect().top) < 2;
 })).toBe(true);
 await button('Back to folder').click();
 await open('/log.tsv');
 await ui(page.locator('td').last()).toHaveText('Low, "warm"\nwater');
});

it('copies JSON paths and values with keyboard focus and falls back to raw text on malformed input', async () => {
 await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {origin});
 await open(paths.json);
 await button('Collapse all').click();
 await ui(page.locator('.json-row')).toHaveCount(1);
 await button('Expand all').click();
 const row = page.locator('.json-row').filter({hasText: 'North pier'});
 for (const [label, value] of [['Copy path', '$.stations[0].name'], ['Copy value', 'North pier']]) {
  const control = row.getByRole('button', {name: label});
  await control.focus();
  await ui(row.locator('.json-actions')).toHaveCSS('opacity', '1');
  await control.press('Enter');
  await ui.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(value);
 }
 await open('/broken.json');
 await ui(page.locator('.data-raw')).toHaveText('{"stations":invalid}');
});

it('uses image contexts for SVG, zooms, and compares dimensions and backdrops without inline script', async () => {
 await open('/wide.svg');
 const img = page.locator('.image-stage img');
 await ui(page.locator('figcaption')).toContainText('3200 × 80');
 const fit = (await img.boundingBox())!.width;
 expect(fit).toBeLessThan(3200);
 await button('Zoom out').click();
 expect((await img.boundingBox())!.width).toBeLessThan(fit);
 await open('/map.svg');
 await ui(img).toHaveAttribute('src', /^blob:/);
 await ui(page.locator('figcaption')).toContainText('150 × 80');
 await button('100%').click();
 await button('Zoom in').click();
 expect((await img.boundingBox())!.width).toBeGreaterThan(150);
 await button('Zoom out').click();
 await button('Fit').click();
 await page.getByLabel('Backdrop').selectOption('Dark');
 await ui(page.locator('.image-stage')).toHaveAttribute('data-backdrop', 'Dark');
 await history();
 await ui(page.locator('.image-pair img')).toHaveCount(2);
 await ui(page.locator('.image-pair figcaption')).toContainText(['v1 · 120 × 80', 'v2 · 150 × 80']);
 await page.getByLabel('Backdrop').selectOption('Light');
 await ui(page.locator('.image-stage').last()).toHaveAttribute('data-backdrop', 'Light');
 await ui(page.locator('#reader svg[onload], #reader script')).toHaveCount(0);
});

it('caps text previews at 1 MiB and never lets a truncated draft replace the file', async () => {
 await open('/large.md');
 await ui(page.getByText('Download to see the rest.')).toBeVisible();
 expect(await page.locator('.plain-text').evaluate(el => el.textContent?.length)).toBe(1024 * 1024);
 await ui(button('Edit')).toBeDisabled();
 await button('View raw').click();
 await ui(page.getByRole('region', {name: 'Raw file'})).toContainText('1048591 bytes');
});
