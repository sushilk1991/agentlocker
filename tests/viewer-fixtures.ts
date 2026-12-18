import type { Browser, Page } from '@playwright/test';
import { createAgent, issueToken, replaceGrants, setAgentStatus } from '../src/agents';
import { authenticate } from '../src/auth';
import { submitWrite } from '../src/file-actions';
import { bytes } from '../src/security';
import { bearer, type database } from './helpers';

type Fixture = Awaited<ReturnType<typeof database>>;
export const paths = {
 markdown: '/Field guide.md', pdf: '/Coast survey.pdf', json: '/Stations.json',
 csv: '/Observations.csv', history: '/Field notes.md',
};
export const drafts = [
 '# Survey plan\n\nMeet at the south pier at dawn.\nWalk the west trail.\n\nBring the field kit.\n',
 '# Survey plan\n\nMeet at the north pier at dawn.\nWalk the west trail.\n\nBring the field kit.\nRecord wind speed at each stop.\n',
 '# Survey plan\n\nMeet at the north pier at noon.\nWalk the east trail.\n\nBring the camera.\n',
];

const guide = `# Reading the tide pools

Survey the same stretch of rocky shore at low tide each week. Keep to the marked route so the counts stay comparable.

## Field protocol

\`\`\`mermaid
flowchart LR
  A[Mark site] --> B[Count species] --> C[Log tide]
\`\`\`

- [x] Calibrate the temperature probe
- [ ] Photograph each plot before counting

## Sampling sites

| Station | Habitat | Plots |
| --- | --- | ---: |
| North pier | Sheltered | 12 |
| West cove | Exposed | 8 |
| Gull point | Mixed | 10 |

## Coverage

Use the number of occupied plots $k$ and the total number of plots $n$ to calculate coverage.

$$
C = \\frac{k}{n} \\times 100\\%
$$

\`\`\`ts
function coverage(k: number, n: number) {
  return n > 0 ? (k / n) * 100 : null;
}
\`\`\`

## Field notes

At North pier, start on the inland side of the timber steps. Follow the chalk marks east and finish beside the rock arch.

> Photograph the entire plot. A close crop can hide changes along the edges.

## Handoff

Save the station log with the original photographs. Include the tide height and the start time of the first count.`;

const stations = [
 {name: 'North pier', zone: 'Sheltered', plots: 12, active: true, sensor: {id: 'NP-04', depth: 0.8}},
 {name: 'West cove', zone: 'Exposed', plots: 8, active: true, sensor: null},
 {name: 'Gull point', zone: 'Mixed', plots: 10, active: false, sensor: {id: 'GP-02', depth: 1.2}},
];
const log = [
 ['North pier', 'Anemone', 18, 'Clear'], ['West cove', 'Shore crab', 7, 'Cloudy'],
 ['Gull point', 'Sea star', 12, 'Clear'], ['North pier', 'Blue mussel', 46, 'Clear'],
 ['West cove', 'Limpet', 23, 'Light rain'], ['Gull point', 'Anemone', 19, 'Overcast'],
 ['North pier', 'Whelk', 4, 'Overcast'], ['West cove', 'Sea star', 8, 'Clear'],
 ['Gull point', 'Shore crab', 11, 'Cloudy'], ['North pier', 'Limpet', 32, 'Clear'],
 ['West cove', 'Blue mussel', 55, 'Light rain'], ['Gull point', 'Whelk', 9, 'Clear'],
 ['North pier', 'Hermit crab', 16, 'Clear'], ['West cove', 'Anemone', 28, 'Overcast'],
 ['Gull point', 'Limpet', 34, 'Cloudy'], ['North pier', 'Sea star', 6, 'Clear'],
];
const csv = ['Station,Species,Count,Weather,Time', ...log.map((row, i) =>
 [...row, '0' + (6 + Math.floor(i / 6)) + ':' + i % 6 + '0'].join(','))].join('\r\n');

// Chromium embeds the local fonts and produces selectable text, without a
// second PDF library or any external sample file.
export async function surveyPdf(browser: Browser, original = false) {
 const page = await browser.newPage();
 try {
  const titles = ['Tide pool survey', 'A closer look at the pier', 'The exposed coast', 'Return visits'];
  const summaries = [
   'The sheltered pools supported the greatest variety of species. Counts rose as the water receded.',
   original ? 'Six plots were accessible in the morning.' : 'All twelve plots were accessible in the morning.',
   'Waves reached the outer markers before the end of the survey. The team finished on the upper ledge.',
   'Repeat the count on the next spring tide. Match each photograph to its station and plot number.',
  ];
  await page.setContent(`<!doctype html><style>
   @page { size: 600px 776px; margin: 0 }
   * { box-sizing: border-box }
   body { margin:0; font: 16px/1.55 Arial; color:#132e36 }
   section { padding:48px; break-after:page; height:776px; position:relative }
   header,footer { display:flex; justify-content:space-between; align-items:center; font-size:13px; letter-spacing:1px }
   header { border-bottom:1px solid #779399; padding-bottom:14px }
   h1 { font: 44px/1.12 Georgia; margin:40px 0 16px; letter-spacing:-1px }
   h2 { font: 24px/1.2 Georgia; margin:32px 0 12px }
   p { margin:0; max-width:480px }
   figure { margin:32px 0 0; padding:24px; background:#eff4f3 }
   figcaption { font-weight:bold; margin-bottom:12px }
   div { display:grid; grid-template-columns:100px auto 40px; gap:12px; align-items:center; margin:10px 0; font-size:14px }
   b { background:#438184; height:14px } span { text-align:right }
   footer { position:absolute; bottom:74px; width:504px; padding-top:12px; border-top:1px solid #779399 }
   </style>` + titles.slice(0, original ? 3 : 4).map((title, i) => `<section>
   <header>MARINE FIELD STUDIES <span>DECEMBER 2026</span></header>
   <h1>${title}</h1><p>${summaries[i]}</p>
   <figure><figcaption>Observations by station</figcaption>
   ${stations.map(({name}, j) => {
    const count = [106, 73, 88][j] - i * 6;
    return `<div>${name}<b style="width:${count * .85}%"></b><span>${count}</span></div>`;
   }).join('')}</figure>
   <h2>Survey method</h2><p>Along the shoreline, the team marked thirty plots across three stations. Each count covered one square metre of rock and the water above it.</p>
   <footer>Coastal ecology programme <span>0${i+1}</span></footer></section>`).join(''));
  return new Uint8Array(await page.pdf({preferCSSPageSize: true, printBackground: true}));
 } finally {await page.close();}
}

export async function seedViewers(f: Fixture, browser: Browser, comparisons = false) {
 const owner = f.context();
 const writers: ReturnType<Fixture['context']>[] = [];
 for (const name of ['Codex', 'Field assistant']) {
  const agent = await createAgent(owner, name);
  const token = await issueToken(owner, agent.id, 'Survey notes');
  await replaceGrants(owner, agent.id, 1, [{prefix: '/', read: true, write: true, delete: false}], []);
  await setAgentStatus(owner, agent.id, 'enabled');
  writers.push(f.context(await authenticate(owner, bearer(token.token, f.env.PUBLIC_ORIGIN + '/api/v1/files'), false)));
 }
 async function write(path: string, data: Uint8Array | string, type: string, index = 0, previous: string | null = null) {
  const result = await submitWrite(writers[index], path, typeof data === 'string' ? bytes(data) : data, type, previous, crypto.randomUUID());
  if (result.status !== 'succeeded' || !result.result_revision) throw new Error('Fixture write failed');
  return result.result_revision;
 }
 const ids: string[] = [];
 for (const [index, text] of drafts.entries()) ids.push(await write(paths.history, text, 'text/markdown', index % 2, ids.at(-1)));
 await write(paths.markdown, guide, 'text/markdown', 1);
 await write(paths.csv, csv, 'text/csv');
 await write(paths.json, JSON.stringify({survey: 'Winter transect', date: '2026-12-18', complete: false, stations, tags: ['intertidal', 'low tide']}, null, 2), 'application/json');
 const previous = comparisons ? await write(paths.pdf, await surveyPdf(browser, true), 'application/pdf') : null;
 await write(paths.pdf, await surveyPdf(browser), 'application/pdf', 1, previous);
 return {ids, write};
}

export async function signIn(page: Page, f: Fixture) {
 await page.goto(f.env.PUBLIC_ORIGIN + '/files');
 await page.getByLabel('Owner token', {exact: true}).fill(f.env.OWNER_TOKEN);
 await page.getByRole('button', {name: 'Sign in', exact: true}).click();
 await page.locator('#file-list .file-row').first().waitFor();
}

// Fail on external resources, including those requested by a frame or worker.
// Keep diagnostics free of document content, credentials and query strings.
export async function watchViewer(page: Page, origin: string) {
 const errors: string[] = [];
 page.on('pageerror', error => errors.push(error.name + ' in viewer'));
 page.on('console', message => {
  if (message.type() === 'error') errors.push(message.text().startsWith('Failed to load resource') ?
   message.text().slice(0, 80) : 'Console error in ' + message.location().url.split('?')[0].split('/').at(-1));
 });
 page.on('dialog', dialog => {errors.push('Unexpected dialog'); void dialog.dismiss();});
 await page.context().route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.origin === origin) return route.continue();
  errors.push('Unexpected external request');
  return route.abort();
 });
 await page.addInitScript(() => {
  const state = globalThis as any;
  state.violations = [];
  addEventListener('securitypolicyviolation', (e: Event) => state.violations.push((e as SecurityPolicyViolationEvent).violatedDirective));
  state.shifts = 0;
  new PerformanceObserver(list => {
   for (const entry of list.getEntries() as any) if (!entry.hadRecentInput) state.shifts += entry.value;
  }).observe({type: 'layout-shift', buffered: true});
 });
 return errors;
}
