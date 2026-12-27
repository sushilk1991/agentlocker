import { mkdir } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { Response as RuntimeResponse } from 'miniflare';
import { createAgent, issueToken, replaceGrants, setAgentStatus } from '../src/agents';
import { saveChannel } from '../src/notifications';
import { saveSecret } from '../src/secrets';
import { askEverywhere, database } from './helpers';
import { browserMatrix, captureScreen, expectNoPageOverflow, screenshotDirectory } from './browser-helpers';
import { key } from './approval-helpers';

const origin = 'http://127.0.0.1:' + (Number(process.env.AL_TEST_PORT_BASE ?? 18765) + 8);
const botToken = '123456789:disposable-telegram-token-canary-000', chat = '987654321', hook = 'https://hooks.example.com/approvals/disposable-path-canary';
// Every page has its own context, so one browser serves the whole file.
let browser: Browser;
beforeAll(async () => {browser = await chromium.launch({headless: true, args: ['--disable-features=MacAppCodeSignClone']});});
afterAll(async () => {await browser?.close();});
describe.each(browserMatrix)('Remote approvals at $width px in $theme', ({width, theme}) => {
 let f: Awaited<ReturnType<typeof database>>, page: Page, token: string, errors: string[];
 let telegramStatus = 200;
 const sent: {url: string; body: any}[] = [];
 beforeAll(async () => {
  f = await database(true, true, async request => {
   const body = await request.text(); sent.push({url: request.url, body: body ? JSON.parse(body) : null});
   return request.url.includes('telegram') ? RuntimeResponse.json({ok: telegramStatus === 200}, {status: telegramStatus}) : RuntimeResponse.json({ok: true});
  }, origin);
  await askEverywhere(f.db);
  const owner = f.context(), agent = await createAgent(owner, 'Release assistant');
  const secret = await saveSecret(owner, {name: 'mail-service', value: 'disposable-browser-key', hosts: ['api.example.com'], injection_header: 'Authorization', scheme: 'bearer'});
  await replaceGrants(owner, agent.id, 1, [{prefix: '/Projects/', read: true, write: true, delete: true}], [{secret_id: secret.id, read: true}]);
  await setAgentStatus(owner, agent.id, 'enabled'); token = (await issueToken(owner, agent.id, 'Prepare the March release')).token;
 });
 async function open() {
  page = await browser.newPage({viewport: {width, height: width === 390 ? 844 : 900}, colorScheme: theme, reducedMotion: 'reduce', hasTouch: width === 390, isMobile: width === 390});
  page.setDefaultTimeout(5000); errors ??= []; page.on('pageerror', error => errors.push(error.message));
  page.on('console', entry => {if (/Content Security Policy/i.test(entry.text())) errors.push(entry.text());});
 }
 async function signIn() {
  await page.goto(origin + '/settings'); await page.getByLabel('Owner token', {exact: true}).fill(f.env.OWNER_TOKEN); await page.getByRole('button', {name: 'Sign in', exact: true}).click();
 }
 beforeEach(open);
 afterEach(async () => {try {expect(errors).toEqual([]);} finally {await page?.close();}});
 afterAll(async () => {await f?.runtime.dispose();});

 const agentCall = async (route: string, init: RequestInit) => {
  const response = await fetch(origin + '/api/v1/' + route, {...init, headers: {authorization: 'Bearer ' + token, 'idempotency-key': key(), ...init.headers}});
  expect([200, 202]).toContain(response.status); return response.json() as Promise<any>;
 };
 const put = (path: string, text: string, revision?: string) => agentCall('files/content?' + new URLSearchParams({path}), {method: 'PUT', body: text,
  headers: {'content-type': 'text/markdown', ...(revision ? {'if-match': `"${revision}"`} : {'if-none-match': '*'})}});
 const send = () => agentCall('proxy/requests', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({secret: 'mail-service', url: 'https://api.example.com/v1/messages?draft=march-release', method: 'POST',
  headers: {'content-type': 'application/json'}, body_text: JSON.stringify({to: 'team@example.com', subject: 'March release', text: 'The release notes are ready for a final look.'}, null, 2)})});
 async function useWebhook() {
  const version = await f.db.prepare("SELECT version FROM notification_channels WHERE kind='webhook'").first<number>('version') ?? 0;
  await saveChannel(f.context(), 'webhook', {expected_version: version, enabled: true, config: {url: hook}}, key());
 }
 async function webhookLink(action: {approval_id: string}) {
  await expect.poll(() => sent.some(item => item.body?.approval_id === action.approval_id)).toBe(true);
  return String(sent.find(item => item.body?.approval_id === action.approval_id)!.body.url);
 }
 const status = async (action: {id: string}) => f.db.prepare('SELECT status FROM actions WHERE id=?').bind(action.id).first<string>('status');
 async function shot(name: string) {
  await expectNoPageOverflow(page); await mkdir(screenshotDirectory, {recursive: true});
  await page.screenshot({path: `${screenshotDirectory}/remote-approval-${name}-${theme}-${width}.png`, animations: 'disabled'});
 }
 /** Contrast of the text that is really painted, not of the design tokens. */
 const contrast = (selector: string) => page.locator(selector).first().evaluate(element => {
  const channels = (color: string) => color.match(/[\d.]+/g)!.map(Number);
  const light = (color: string) => {const [r, g, b] = channels(color).slice(0, 3).map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return r * 0.2126 + g * 0.7152 + b * 0.0722;};
  let surface: Element | null = element; while (surface && channels(getComputedStyle(surface).backgroundColor)[3] === 0) surface = surface.parentElement;
  const [a, b] = [light(getComputedStyle(element).color), light(getComputedStyle(surface!).backgroundColor)]; return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
 });

 it('sets up, tests, fails, pauses and removes channels without showing saved details again', async () => {
  await signIn(); let panel = page.locator('#notifications'); const notice = page.locator('#notifications-notice');
  await ui(panel.getByText('Not set up')).toHaveCount(3); await captureScreen(page, 'notifications-empty', width, theme);
  await panel.getByRole('button', {name: 'Set up Telegram'}).click(); await ui(panel.getByLabel('Bot token')).toBeFocused(); await captureScreen(page, 'notifications-telegram-form', width, theme);
  await panel.getByLabel('Bot token').fill('123:short'); await panel.getByLabel('Chat ID').fill(chat); await panel.getByRole('button', {name: 'Save Telegram'}).click();
  await ui(notice).toContainText('Enter the full bot token'); await ui(panel.getByLabel('Chat ID')).toHaveValue(chat);
  await panel.getByLabel('Bot token').fill(botToken); await panel.getByRole('button', {name: 'Save Telegram'}).click(); await ui(notice).toHaveText('Telegram saved. Send a test to check it.');
  await panel.getByRole('button', {name: 'Set up ntfy'}).click(); await panel.getByRole('button', {name: 'Generate'}).click();
  const topic = await panel.getByLabel('Topic').inputValue(); expect(topic).toMatch(/^locker-[0-9a-f]{32}$/);
  await panel.getByRole('button', {name: 'Save ntfy'}).click(); await ui(notice).toContainText('ntfy saved');
  await panel.getByRole('button', {name: 'Set up Webhook'}).click(); await panel.getByLabel('Webhook URL').fill(hook); await panel.getByRole('button', {name: 'Save Webhook'}).click(); await ui(notice).toContainText('Webhook saved');
  telegramStatus = 401; await panel.getByRole('button', {name: 'Send Telegram test'}).click(); await ui(notice).toHaveText('The Telegram test was not delivered.');
  await ui(panel.locator('[data-channel=telegram]')).toContainText('Telegram refused it (401). Check the bot token and chat ID.');
  telegramStatus = 200; await panel.getByRole('button', {name: 'Send ntfy test'}).click(); await ui(notice).toHaveText('Test sent to ntfy.');
  await panel.getByRole('switch', {name: 'Webhook notifications'}).click(); await ui(panel.getByRole('switch', {name: 'Webhook notifications'})).toHaveAttribute('aria-checked', 'false');
  await captureScreen(page, 'notifications', width, theme);
  expect(sent.map(item => new URL(item.url).hostname)).toEqual(['api.telegram.org','ntfy.sh']);
  for (const selector of ['.channel-failed','#notifications .hint, #notifications p']) expect(await contrast(selector)).toBeGreaterThanOrEqual(4.5);
  // A full-page capture turns touch emulation off, so measure targets on a new page.
  await page.close(); await open(); await signIn(); panel = page.locator('#notifications'); await ui(panel.getByRole('switch')).toHaveCount(3);
  if (width === 390) for (const button of await panel.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const visible = await page.content() + JSON.stringify(await page.evaluate(() => ({...localStorage, ...sessionStorage})));
  for (const secret of [botToken, chat, topic, 'disposable-path-canary']) expect(visible.includes(secret)).toBe(false);
  await panel.getByRole('button', {name: 'Remove Telegram'}).click(); await page.getByRole('alertdialog').getByRole('button', {name: 'Confirm decision'}).click(); await ui(panel.locator('[data-channel=telegram]')).toContainText('Not set up');
  await panel.getByRole('button', {name: 'Remove ntfy'}).click(); await page.getByRole('alertdialog').getByRole('button', {name: 'Confirm decision'}).click(); await ui(panel.locator('[data-channel=ntfy]')).toContainText('Not set up');
  await panel.getByRole('switch', {name: 'Webhook notifications'}).click(); await ui(panel.getByRole('switch', {name: 'Webhook notifications'})).toHaveAttribute('aria-checked', 'true');
  expect(await f.db.prepare('SELECT kind,enabled FROM notification_channels').all().then(r => r.results)).toEqual([{kind: 'webhook', enabled: 1}]);
 }, 40000);

 it('shows the whole request, does nothing until a button is pressed, then decides once', async () => {
  await useWebhook(); const before = sent.length, action = await send(), url = await webhookLink(action); expect(sent).toHaveLength(before + 1);
  const opened = await page.goto(url); expect(opened!.status()).toBe(200); await page.reload();
  await ui(page.getByRole('heading', {level: 1})).toHaveText('Send this request?');
  for (const text of ['Release assistant','Prepare the March release','POST https://api.example.com/v1/messages?draft=march-release','mail-service','team@example.com']) await ui(page.getByText(text).first()).toBeVisible();
  const approve = page.getByRole('button', {name: 'Approve'}), deny = page.getByRole('button', {name: 'Deny'});
  // Both choices stay on screen, whatever the request length.
  for (const button of [approve, deny]) {await ui(button).toBeInViewport({ratio: 1}); const box = (await button.boundingBox())!; expect(box.height).toBeGreaterThanOrEqual(48); expect(box.width).toBeGreaterThanOrEqual(120);}
  for (const selector of ['.approve','.deny','h1','dt','dd','.brand','.note','.note a','.id code','pre']) expect(await contrast(selector), selector).toBeGreaterThanOrEqual(4.5);
  await shot('request'); expect(await status(action)).toBe('pending');
  await approve.click(); await ui(page.getByRole('heading', {level: 1})).toHaveText('Approved'); await shot('approved');
  await expect.poll(() => status(action)).toBe('succeeded'); expect(sent.filter(item => item.url.startsWith('https://api.example.com/'))).toHaveLength(1);
  await page.goto(url); await ui(page.getByRole('heading', {level: 1})).toHaveText('Already approved'); await ui(page.getByRole('button')).toHaveCount(0); await shot('already-approved');
 }, 30000);

 it('reviews a file replacement by keyboard and lets the owner deny it', async () => {
  await useWebhook(); const path = '/Projects/Releases/March release notes with a long descriptive name.md', first = await put(path, '# March\n\nDraft.\n');
  const action = await put(path, '# March release\n\n' + Array.from({length: 40}, (_, i) => `- Change ${i + 1}: faster file previews`).join('\n') + '\n', first.result_revision);
  await page.goto(await webhookLink(action)); await ui(page.getByRole('heading', {level: 1})).toHaveText('Replace this file?'); await ui(page.getByText(path)).toBeVisible(); await ui(page.getByText('# March release')).toBeVisible();
  await shot('file');
  await page.keyboard.press('Tab'); await ui(page.locator('pre')).toBeFocused(); await page.keyboard.press('Tab'); await ui(page.getByRole('button', {name: 'Deny'})).toBeFocused();
  expect(await page.getByRole('button', {name: 'Deny'}).evaluate(element => getComputedStyle(element).outlineStyle)).toBe('solid');
  await page.keyboard.press('Enter'); await ui(page.getByRole('heading', {level: 1})).toHaveText('Denied'); expect(await status(action)).toBe('denied');
  const read = await fetch(origin + '/api/v1/files/content?' + new URLSearchParams({path}), {headers: {authorization: 'Bearer ' + token}}); expect(await read.text()).toBe('# March\n\nDraft.\n');
  await page.goto(origin + '/review/not-a-link'); await ui(page.getByRole('heading', {level: 1})).toHaveText('This link doesn’t work'); await shot('invalid-link');
 }, 30000);
});
