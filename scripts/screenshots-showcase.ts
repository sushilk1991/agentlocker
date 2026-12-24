// Captures the owner app and the phone approval page from throwaway lockers.
// Usage: npm run screenshots:showcase -- <output folder> [name,name]
import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { showcase } from './showcase-fixture';

const [out = 'test-results/showcase', only] = process.argv.slice(2), wanted = only?.split(',');
await mkdir(out, {recursive: true});
const browser = await chromium.launch({headless: true, args: ['--disable-features=MacAppCodeSignClone']});

async function capture(width: number, theme: 'light' | 'dark', port: number) {
 const origin = 'http://127.0.0.1:' + port, demo = await showcase(origin), mobile = width === 390;
 const context = await browser.newContext({viewport: {width, height: mobile ? 844 : 900}, deviceScaleFactor: 2, hasTouch: mobile, isMobile: mobile, colorScheme: theme, locale: 'en-US'});
 const page = await context.newPage(); page.setDefaultTimeout(9000); page.on('pageerror', error => console.error(width, theme, error.message));
 const shot = async (name: string, fullPage = false) => {
  if (wanted && !wanted.includes(name)) return;
  await page.waitForTimeout(1300);
  const wide = await page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  if (wide) console.error(`${name} ${theme} ${width}: ${wide}px too wide`);
  // Grow the window instead of stitching, so the tab bar stays at the bottom.
  const height = fullPage ? await page.evaluate('document.documentElement.scrollHeight') as number : 0, before = page.viewportSize()!;
  if (height > before.height) {await page.setViewportSize({width, height}); await page.waitForTimeout(300);}
  await page.screenshot({path: `${out}/${name}-${theme}-${width}.png`}); await page.setViewportSize(before);
 };
 const go = async (route: string) => {await page.evaluate(`history.pushState({}, '', ${JSON.stringify(route)}); dispatchEvent(new PopStateEvent('popstate'))`); await page.waitForTimeout(500);};
 const signIn = async () => {await page.getByLabel('Owner token', {exact: true}).fill(demo.env.OWNER_TOKEN); await page.getByRole('button', {name: 'Sign in', exact: true}).click(); await page.getByRole('button', {name: 'Refresh now'}).waitFor();};
 try {
  await page.goto(origin + '/'); await shot('sign-in'); await signIn();
  await shot('home', true);
  const first = await demo.send(); await page.getByRole('button', {name: 'Refresh now'}).click(); await page.getByText('Hold to approve').waitFor();
  await shot('home-knocking'); await shot('home-knocking-full', true);
  await go('/agents'); await shot('agents'); await go('/agents?connect=1'); await shot('connect');
  await page.getByLabel('Task', {exact: true}).fill('Tidy the changelog'); await page.getByLabel('Folder it can open').fill('/website/');
  await go('/agents'); await go('/agents/' + demo.agents.claude.id); await shot('agent', true);
  await go('/secrets'); await shot('keys', true); await go('/activity'); await shot('activity');
  await go('/approvals'); await page.locator('#approval-list input').first().check(); await page.getByText('Complete review data').waitFor(); await shot('approvals', true);
  await go('/audit'); await shot('audit'); await go('/settings'); await shot('settings', true); await go('/files?open=/website/Release notes.md'); await shot('files');
  await go('/'); const hold = page.getByRole('button', {name: 'Hold to approve'}); await hold.scrollIntoViewIfNeeded();
  await hold.hover(); await page.mouse.down(); await page.waitForTimeout(900); await page.mouse.up();
  await page.getByRole('heading', {name: 'Approved'}).waitFor(); await page.evaluate('scrollTo(0,0)'); await shot('home-approved');
  await go('/agents?connect=1'); await page.getByLabel('Task', {exact: true}).fill('Tidy the changelog'); await page.getByLabel('Folder it can open').fill('/website/');
  await page.getByRole('button', {name: 'Make the pass'}).click(); await page.locator('#connect-token').waitFor();
  const token = /al_[0-9a-f]+/.exec((await page.locator('#connect-token').textContent())!)![0];
  // The key belongs to a locker that is thrown away, but never print one.
  await page.locator('#connect-token').evaluate(node => {node.textContent = node.textContent!.replace(/al_[0-9a-f]+/, 'al_••••••••••••••••••••••••••••••••••••••••');});
  await shot('connect-key');
  await demo.runtime.dispatchFetch(origin + '/api/v1/files?prefix=%2Fwebsite%2F', {headers: {authorization: 'Bearer ' + token}});
  await page.getByRole('heading', {name: 'Claude Code 2 is in'}).waitFor({timeout: 9000}); await shot('connect-done');
  await page.goto((await demo.send()).url); await shot('phone-pending'); await shot('phone-pending-full', true);
  await page.getByRole('button', {name: 'Approve'}).click(); await shot('phone-approved');
  await page.goto((await demo.remove()).url); await shot('phone-delete'); await page.getByRole('button', {name: 'Deny'}).click(); await shot('phone-denied');
  await page.goto(origin + '/review/nope'); await shot('phone-closed');
  void first;
 } finally {await context.close(); await demo.runtime.dispose();}
}
const jobs = [[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']] as const;
const results = await Promise.allSettled(jobs.map(([width, theme], i) => capture(width, theme, 18800 + i * 20)));
await browser.close();
for (const [i, result] of results.entries()) if (result.status === 'rejected') {console.error(...jobs[i], result.reason); process.exitCode = 1;}
