import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import Markdown from '../web/src/viewers/markdown';
import { canRenderDiagram } from '../web/src/viewers/markdown-diagram';

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, {text}));

it('strips raw HTML, script tags and event handlers while preserving ordinary Markdown', () => {
 const html = render('# Document\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(2)>\n\n**Keep** <iframe srcdoc="boom"></iframe>\n\n<svg onload="alert(3)"></svg>');
 expect(html).toContain('<strong>Keep</strong>');
 expect(html).not.toMatch(/<script|<iframe|<img|<svg|<object|onerror=|onload=/i);
});

it('drops executable URL schemes even if escaped or mixed-case and shows safe destinations', () => {
 const html = render('[x](javascript:alert(1)) [y](jAvAsCrIpT:evil) [z](vbscript:x) [data](data:text/html,bad) [q](java&#x73;cript:alert) [read](https://example.org/manual)');
 expect(html).toContain('x y z data q');
 expect(html).toContain('rel="noopener noreferrer"');
 expect(html).toContain('title="https://example.org/manual"');
 expect(html.match(/href=/g)).toHaveLength(1);
});

it('only shows a placeholder before remote images receive explicit consent', () => {
 const html = render('![Plan](https://example.org/pic.png) ![bad](data:image/png;base64,abc)');
 expect(html).toContain('Load image from example.org');
 expect(html).not.toMatch(/<img|<link|data:image/);
});

it('rejects hostile Mermaid directives, callbacks and front matter before rendering', () => {
 const attack = 'flowchart LR\nA-->B\nclick A "javascript:alert(1)"';
 expect(canRenderDiagram(attack)).toBe(false);
 expect(canRenderDiagram('%%{init: {"securityLevel":"loose"}}%%\nflowchart TD\nA-->B')).toBe(false);
 expect(canRenderDiagram('---\nconfig:\n  securityLevel: loose\n---\nflowchart TD\nA-->B')).toBe(false);
 expect(canRenderDiagram('graph TD;A-->B; click A callback')).toBe(false);
 expect(canRenderDiagram('flowchart LR\n A-->B')).toBe(true);
 const html = render('```mermaid\n' + attack + '\n```');
 expect(html).toContain('Diagram unavailable');
 expect(html).not.toMatch(/<img|<script|<a\s/);
});

it('renders GFM, highlighted code and inline and block math without trusting math commands', () => {
 const html = render('- [x] Reviewed\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst n = 42;\n```\n\n$x^2$\n\n$$a+b$$\n\n$\\href{javascript:alert(1)}{test}$');
 expect(html).toContain('type="checkbox"');
 expect(html).toContain('<table>');
 expect(html).toContain('hljs-keyword');
 expect(html).toContain('class="katex-display"');
 expect(html).toContain('class="katex"');
 expect(html).not.toContain('<a ');
});

it('does not offer URLs that disguise a host behind credentials', () => {
 const html = render('[Manual](https://example.org@tracker.invalid/manual) ![Pixel](https://user:pass@tracker.invalid/a.png)');
 expect(html).not.toMatch(/href=|tracker\.invalid|Load image|<img/);
});

it('keeps HTML fences as highlighted text and blocks resource-bearing math commands', () => {
 const html = render('```html\n<script>run()</script><img src="x" onerror="run()">\n```\n\n$\\includegraphics{https://tracker.invalid/a.png}$');
 expect(html).toContain('hljs-tag');
 expect(html).toContain('run()');
 expect(html).not.toMatch(/<script|<img|<image|<link|<iframe|src="https:/i);
});

it('keeps embedded HTML and inline interactions in Mermaid as inert source', () => {
 for (const source of [
  'graph TD\nA["<foreignObject><script>run()</script></foreignObject>"]',
  'graph TD\nA["<img src=x onerror=run()>"]',
  'flowchart LR\nA-->B click B callback',
 ]) {
  const html = render('```mermaid\n' + source + '\n```');
  expect(html).toContain('Diagram unavailable');
  expect(html).not.toMatch(/<foreignObject|<script|<img/i);
 }
});
