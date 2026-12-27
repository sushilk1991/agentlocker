import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { Response as RuntimeResponse } from 'miniflare';
import { askEverywhere, database } from './helpers';
import { browserMatrix, expectNoPageOverflow } from './browser-helpers';
import { key, requestFor, setupAgent } from './approval-helpers';
import { decideApproval, reviewApproval } from '../src/approvals';
import { submitWrite } from '../src/file-actions';
import { gateFileRead } from '../src/file-read-actions';
import { submitProxy } from '../src/proxy';
import { bytes } from '../src/security';

const origin = 'http://127.0.0.1:' + (Number(process.env.AL_TEST_PORT_BASE ?? 18765) + 9);
// Every page has its own context, so one browser serves the whole file.
let browser: Browser;
beforeAll(async () => {browser = await chromium.launch({headless: true, args: ['--disable-features=MacAppCodeSignClone']});});
afterAll(async () => {await browser?.close();});
describe.each(browserMatrix)('Home at $width px in $theme', ({width, theme}) => {
 let f: Awaited<ReturnType<typeof database>>, agent: Awaited<ReturnType<typeof setupAgent>>, page: Page, errors: string[];
 let sent = 0;
 beforeAll(async () => {
  f = await database(true, true, async () => {sent++; return RuntimeResponse.json({ok: true});}, origin);
  await askEverywhere(f.db); agent = await setupAgent(f);
 });
 beforeEach(async () => {
  sent = 0; errors = [];
  page = await browser.newPage({viewport: {width, height: width === 390 ? 844 : 900}, colorScheme: theme, reducedMotion: 'reduce'}); page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', entry => {if (/Content Security Policy/i.test(entry.text())) errors.push(entry.text());});
  await page.goto(origin); await page.getByLabel('Owner token', {exact: true}).fill(f.env.OWNER_TOKEN); await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await ui(page.locator('.home-hero')).toBeVisible();
 });
 afterEach(async () => {try {expect(errors).toEqual([]);} finally {await page?.close();}});
 afterAll(async () => {await f?.runtime.dispose();});
 const card = () => page.getByRole('region', {name: 'Waiting for you'});
 const approve = () => card().getByRole('button', {name: /^(Hold to approve|Keep holding)$/});
 const ask = (body = 'hello') => submitProxy(agent.c, requestFor(agent.secret, {body_text: body}), key());
 const status = (id: string) => f.db.prepare('SELECT status FROM actions WHERE id=?').bind(id).first<string>('status');
 async function knock(body?: string) {const action = await ask(body); await page.getByRole('button', {name: 'Refresh now'}).click(); await ui(card()).toBeVisible(); return action;}

 it('approves only after a full hold, sends once, and shows the outcome', async () => {
  await ui(page.getByRole('heading', {name: 'Protected'})).toBeVisible();
  const action = await knock('March release'); await ui(page.locator('.home-hero')).toContainText('is knocking');
  for (const text of ['POST https://api.example.com/v1/send?a=1&b=2', agent.secret!.name, 'approval-task', 'March release']) await ui(card()).toContainText(text);
  await ui(approve()).toBeEnabled(); await expectNoPageOverflow(page);
  // Both choices are reachable without scrolling, above the tab bar.
  if (width === 390) {
   const bar = (await page.locator('.tabbar').boundingBox())!;
   for (const button of [approve(), card().getByRole('button', {name: 'Deny'})]) {const box = (await button.boundingBox())!; expect(box.y + box.height).toBeLessThanOrEqual(bar.y); expect(box.height).toBeGreaterThanOrEqual(48);}
  }
  await approve().click(); await ui(approve()).toHaveText('Keep holding');
  await page.waitForTimeout(900); expect(await status(action.id)).toBe('pending'); expect(sent).toBe(0);
  await approve().click({delay: 900});
  await ui(page.getByRole('heading', {name: 'Approved'})).toBeVisible(); await ui(page.getByText('Done. The agent has its answer.')).toBeVisible();
  expect(await status(action.id)).toBe('succeeded'); expect(sent).toBe(1);
  await page.getByRole('button', {name: 'Done'}).click(); await ui(page.getByRole('heading', {name: 'Protected'})).toBeVisible();
 });

 it('denies by keyboard, and asks in a dialog when assistive technology clicks', async () => {
  const first = await knock(), deny = card().getByRole('button', {name: 'Deny'});
  await ui(deny).toBeEnabled(); await deny.focus(); await page.keyboard.press('Enter');
  await ui(page.getByRole('heading', {name: 'Denied'})).toBeVisible(); expect(await status(first.id)).toBe('denied');
  const second = await ask(); await page.getByRole('button', {name: 'Refresh now'}).click(); await page.getByRole('button', {name: /^(Next request|Done)$/}).click();
  await ui(approve()).toBeEnabled(); await approve().evaluate(element => (element as HTMLElement).click());
  const dialog = page.getByRole('alertdialog'); await ui(dialog).toContainText('Approve this request'); expect(await status(second.id)).toBe('pending');
  await dialog.getByRole('button', {name: 'Cancel'}).click(); expect(await status(second.id)).toBe('pending');
  await approve().focus(); await page.keyboard.down('Enter'); await page.waitForTimeout(900); await page.keyboard.up('Enter');
  await ui(page.getByRole('heading', {name: 'Approved'})).toBeVisible(); await expect.poll(() => status(second.id)).toBe('succeeded'); expect(sent).toBe(1);
 });

 it('keeps approval locked when the request does not match its digest', async () => {
  await page.route('**/owner/approvals/*', async route => {const response = await route.fetch(), data = await response.json(); data.digest = '0'.repeat(64); await route.fulfill({response, json: data});});
  const action = await knock(); await ui(card().getByRole('alert')).toContainText('Action digest does not match'); await ui(approve()).toBeDisabled();
  await approve().evaluate(element => (element as HTMLElement).click()); await ui(page.getByRole('alertdialog')).toHaveCount(0);
  await card().getByRole('button', {name: 'Deny'}).click(); await ui(page.getByText(/Nothing was decided: digest conflict/)).toBeVisible(); expect(await status(action.id)).toBe('pending'); expect(sent).toBe(0);
  await page.unrouteAll({behavior: 'wait'});
  const {digest} = await reviewApproval(f.context(), action.approval_id!); await decideApproval(f.context(), action.approval_id!, digest, 'deny');
 });

 it('names the file, folder and search behind a request to read, and shows hidden characters', async () => {
  const path = '/mine/gated/' + key() + '.txt'; await submitWrite(f.context(), path, bytes('Private notes'), 'text/plain', null, key());
  for (const [id, operation] of [['ask-read', 'file.read'], ['ask-list', 'files.list']]) await f.db.prepare("INSERT OR IGNORE INTO approval_rules VALUES(?,?,'/mine/gated/',NULL,1,0)").bind(id, operation).run();
  const refresh = () => page.getByRole('button', {name: 'Refresh now'}).click(), deny = async () => {
   await card().getByRole('button', {name: 'Deny'}).click(); await ui(page.getByRole('heading', {name: 'Denied'})).toBeVisible(); await page.getByRole('button', {name: /^(Next request|Done)$/}).click();
  };
  await gateFileRead(agent.c, 'file.read', path, key()); await refresh();
  await ui(card()).toContainText('wants to read a file'); await ui(card()).toContainText(path); await ui(card()).toContainText('Private notes'); await deny();
  await gateFileRead(agent.c, 'files.list', '/mine/gated/', key(), {limit: 100, q: 'salary', filters: {type: 'pdf'}}); await refresh();
  await ui(card()).toContainText('wants to search a folder'); for (const text of ['/mine/gated/', 'salary', 'type: pdf']) await ui(card()).toContainText(text); await deny();
  // Tag characters spell "run" and render as nothing.
  await ask('hello\u{e0072}\u{e0075}\u{e006e}'); await refresh(); await ui(card()).toContainText('hello\\u{e0072}\\u{e0075}\\u{e006e}'); await deny();
 });

 it('keeps the decided card while polling brings other requests', async () => {
  const first = await knock('first request'); await ui(approve()).toBeEnabled();
  let release = () => {}; const held = new Promise<void>(resolve => {release = resolve;});
  await page.route('**/batch-decision', async route => {const response = await route.fetch(); await held; await route.fulfill({response});});
  await approve().click({delay: 900}); await expect.poll(() => status(first.id)).toMatch(/ready|executing|succeeded/);
  // The queue changes while the answer is still on its way.
  const second = await ask('second request'); const polled = page.waitForResponse('**/owner/approvals?**'); await page.getByRole('button', {name: 'Refresh now'}).click(); await polled; await page.waitForTimeout(300);
  await ui(card()).toContainText('first request'); await ui(card().getByRole('button', {name: 'Sealing…'})).toBeDisabled(); release();
  await ui(page.getByRole('heading', {name: 'Approved'})).toBeVisible(); await ui(card()).toHaveCount(0); expect(await status(second.id)).toBe('pending');
  await page.getByRole('button', {name: /^(Next request|Done)$/}).click(); await ui(card()).toContainText('second request'); expect(sent).toBe(1);
  await page.unrouteAll({behavior: 'wait'}); await card().getByRole('button', {name: 'Deny'}).click(); await expect.poll(() => status(second.id)).toBe('denied');
 });

 it('connects a new agent, shows its key once, and notices the first request', async () => {
  const path = `/projects/${width}-${theme}.txt`; await submitWrite(f.context(), path, bytes('Hello, agent'), 'text/plain', null, key());
  await page.getByRole('link', {name: /^Connect an agent/}).click();
  const sheet = page.getByRole('dialog'); await ui(sheet).toHaveAccessibleName('Connect an agent');
  await sheet.getByText('Codex', {exact: true}).click(); await ui(sheet.getByLabel('Name on the pass')).toHaveValue('Codex');
  await sheet.getByLabel('Task', {exact: true}).fill('Fix the checkout bug'); await expectNoPageOverflow(page);
  await sheet.getByRole('button', {name: 'Make the pass'}).click();
  await ui(sheet).toHaveAccessibleName('Hand over the key'); await ui(sheet).toContainText('[mcp_servers.agentlocker]');
  const token = (await sheet.locator('#connect-token').innerText()).match(/al_[a-f0-9]{64}/)![0];
  expect(await sheet.locator('.snippet').nth(1).innerText()).not.toContain(token);
  const get = (path: string, method = 'GET') => fetch(origin + '/api/v1/files/content?' + new URLSearchParams({path}), {method, headers: {authorization: 'Bearer ' + token, 'idempotency-key': key(), 'if-none-match': '*'}, ...(method === 'PUT' && {body: 'no'})});
  const read = await get(path); expect(read.status).toBe(200); expect(await read.text()).toBe('Hello, agent');
  // The pass opens one folder, for reading only.
  expect((await get('/mine/x')).status).toBe(403); expect((await get('/projects/new.txt', 'PUT')).status).toBe(403);
  await ui(sheet).toHaveAccessibleName('Codex is in'); await expectNoPageOverflow(page);
  expect((await page.content() + JSON.stringify(await page.evaluate(() => ({...localStorage, ...sessionStorage})))).includes(token)).toBe(false);
  await sheet.getByRole('button', {name: 'Done'}).click(); await ui(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', {name: 'Connect agent', exact: true}).click(); await page.getByRole('dialog').getByText('Codex', {exact: true}).click();
  await ui(page.getByLabel('Name on the pass')).toHaveValue('Codex 2'); await page.keyboard.press('Escape'); await ui(page.getByRole('dialog')).toHaveCount(0);
 });
});
