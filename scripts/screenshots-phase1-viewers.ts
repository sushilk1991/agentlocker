// Run with npm run screenshots:phase1-viewers. The files and identities only
// exist in this disposable local Worker.
import { mkdir, stat } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { database } from '../tests/helpers';
import { paths, seedViewers, signIn, watchViewer } from '../tests/viewer-fixtures';

const browserMatrix = [1280, 390].flatMap(width => (['light','dark'] as const).map(theme => ({width, theme})));
const origin = 'http://127.0.0.1:18772';
const dir = 'docs/screenshots/phase1-viewers';
const f = await database(true, true, undefined, origin);
try {
 await mkdir(dir, {recursive: true});
 const browser = await chromium.launch({headless: true, args: ['--disable-features=MacAppCodeSignClone']});
 try {
  const {write, ids} = await seedViewers(f, browser);
  for (const [name, text] of [
   ['/Archive/Survey.md', '# Earlier surveys'], ['/Photos/Index.md', '# Contact sheets'],
   ['/Reports/November.md', '# November summary'], ['/Equipment.txt', 'Probe, camera, markers'],
   ['/Route.md', '# Walking route'], ['/Species list.csv', 'Species,Count'],
  ]) await write(name, text, 'text/plain');
  const today = new Date();
  const time = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 9, 30);
  await f.db.prepare('UPDATE files SET modified_at=?').bind(time).run();
  for (const [i, id] of ids.entries()) {
   await f.db.prepare('UPDATE file_revisions SET published_at=?,retain_until=CASE WHEN retain_until IS NULL THEN NULL ELSE ? END WHERE id=?')
    .bind(time - (2 - i) * 42 * 60000, time + 7 * 86400000, id).run();
  }
  let count = 0;
  for (const {width, theme} of browserMatrix) {
   const mobile = width === 390;
   const page = await browser.newPage({viewport: {width, height: mobile ? 844 : 900}, hasTouch: mobile, isMobile: mobile,
    colorScheme: theme, reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC'});
   const errors = await watchViewer(page, origin);
   await signIn(page, f);
   for (const [name, path] of Object.entries(paths)) {
    const button = (name: string) => page.getByRole('button', {name, exact: true});
    await button('Open ' + path).click();
    const reader = page.locator('#reader');
    if (name === 'markdown') {
     const outline = reader.locator('.markdown-outline');
     await expect(outline).toBeVisible();
     expect(await outline.locator('button').evaluateAll(items =>
      items.every(item => item.scrollWidth <= item.clientWidth))).toBe(true);
     for (const selector of ['table', 'input[type=checkbox]', '.hljs-keyword', '.katex-display']) {
      await expect(reader.locator(selector).first()).toBeVisible();
     }
     await reader.getByAltText('Mermaid diagram').evaluate(async (el: {decode(): Promise<void>}) => el.decode());
    } else if (name === 'pdf') {
     await reader.getByRole('searchbox').fill('shoreline');
     await expect(reader.locator('.pdf-find-count')).toHaveText('1 of 4');
     await expect(reader.locator('.pdf-thumbnails canvas')).toHaveCount(4);
     await expect(reader.locator('.textLayer mark').first()).toBeVisible();
    } else if (name === 'csv') {
     await button('Count').click();
     await button('Count').click();
     await expect(reader.locator('th[aria-sort=descending]')).toHaveText('Count');
    } else if (name === 'json') {
     await reader.locator('.json-toggle').filter({hasText: '[0]'}).click();
    } else {
     await reader.getByRole('button', {name: /versions/i}).click();
     await reader.locator('.version-row').filter({hasText: 'v2'}).click();
     await expect(reader.locator('#compare')).toHaveValue(ids[0]);
     await expect(reader.locator('.line-diff mark').first()).toBeVisible();
     await expect(button('Restore this version')).toBeEnabled();
    }
    await expect(page.locator('.skeleton, input[type=password], #issued-token')).toHaveCount(0);
    await expect(page.locator('[data-primary]:visible')).toHaveCount(1);
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    await page.evaluate('document.fonts.ready.then(() => window.scrollTo(0, 0))');
    if (mobile) {
     expect(await page.evaluate("matchMedia('(pointer: coarse)').matches")).toBe(true);
     const targets = await reader.locator('button:visible,select:visible').evaluateAll(controls =>
      controls.filter(control => {
       const box = control.getBoundingClientRect();
       return box.height < 44 || box.width < 44;
      }).map(control => control.getAttribute('aria-label') || control.className));
     expect(targets, name + ' touch controls').toEqual([]);
    } else await page.mouse.move(0, 0);
    const body = await page.locator('body').innerText();
    if (body.includes(f.env.OWNER_TOKEN) || /al_[a-f0-9]{64}/.test(body)) throw new Error('Unsafe fixture');
    const file = dir + '/' + (name === 'history' ? 'history-diff' : name) + '-' + theme + '-' + width + '.png';
    // Chromium's fullPage override can turn off touch emulation for the
    // rest of the tab. Grow the viewport explicitly for long documents.
    const height = mobile ? 844 : 900;
    const fullHeight = name === 'markdown' || name === 'history'
     ? await page.evaluate<number>('document.documentElement.scrollHeight') : height;
    if (fullHeight > height) await page.setViewportSize({width, height: fullHeight});
    await page.screenshot({path: file, animations: 'disabled'});
    if (fullHeight > height) await page.setViewportSize({width, height});
    expect((await stat(file)).size).toBeGreaterThan(5000);
    count++;
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => (globalThis as any).violations)).toEqual([]);
    if (mobile) await button('Back to folder').click();
   }
   const shift = await page.evaluate(() => (globalThis as any).shifts);
   console.log(theme, width, 'CLS', shift);
   expect(shift).toBe(0);
   await page.close();
  }
  expect(count).toBe(20);
  console.log('Wrote', count, 'PNGs in', dir);
 } finally {await browser.close();}
} finally {await f.runtime.dispose();}
