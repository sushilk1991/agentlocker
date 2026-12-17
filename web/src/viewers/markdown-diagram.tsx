import { useEffect, useState } from 'react';
import { stripStyles } from './passive';
import DOMPurify from 'dompurify';

// Never let a document change renderer settings, register callbacks or define links.
export function canRenderDiagram(source: string) {
 return source.length <= 32_768 &&
  !/^\s*---|%%\s*\{|(?:^|[;\s])click\s|\b(?:javascript|vbscript|data)\s*:/im.test(source) &&
  !/<\s*\/?\s*(?:script|iframe|foreignObject|img|image|style|svg)\b/i.test(source);
}

async function renderDiagram(source: string) {
 const {createMermaid} = await import('mermaid');
 const style = getComputedStyle(document.documentElement);
 const token = (name: string) => style.getPropertyValue('--' + name).trim();
 const renderer = createMermaid();
 renderer.initialize({
  startOnLoad: false, securityLevel: 'strict', imageLabels: false, linkSchemes: [],
  output: {cssVariables: false, dataAst: false}, limits: {maxNodes: 300, maxEdges: 500, maxDepth: 24, maxOutputLength: 1_000_000},
  theme: 'base', darkMode: document.documentElement.classList.contains('dark'),
  themeVariables: {
   fontFamily: 'system-ui, sans-serif', fontSize: '14px', background: token('card'),
   primaryColor: token('wash'), primaryTextColor: token('foreground'), primaryBorderColor: token('border-strong'),
   secondaryColor: token('background'), tertiaryColor: token('card'), lineColor: token('muted'),
  },
  flowchart: {minNodeWidth: 64, rankSpacing: 28, nodeSpacing: 24, padding: 12},
 });
 // Mermaid renders to a string without mounting a DOM or binding interactions.
 // Keep only passive drawing primitives. The result stays inside an image document.
 const {svg, width, height} = await renderer.render('diagram', source);
 const fragment = DOMPurify.sanitize(stripStyles(svg), {
  RETURN_DOM_FRAGMENT: true, ALLOW_DATA_ATTR: false,
  ALLOWED_TAGS: ['svg','title','desc','g','rect','path','polygon','polyline','line','text','tspan','circle','ellipse','defs','marker','clipPath'],
  FORBID_ATTR: ['style','href','xlink:href','src'],
 });
 if (!fragment) throw new Error('Unsupported renderer');
 const root = fragment.querySelector('svg');
 if (!root) throw new Error('Invalid diagram');
 for (const node of fragment.querySelectorAll('*')) {
  for (const attr of Array.from(node.attributes)) {
   if (/url\s*\(/i.test(attr.value) && !/^url\(#[\w-]+\)$/.test(attr.value)) node.removeAttribute(attr.name);
  }
 }
 return {width, height, image: new Blob([new XMLSerializer().serializeToString(root)], {type: 'image/svg+xml'})};
}

export function Diagram({source}: {source: string}) {
 const allowed = canRenderDiagram(source);
 const [result, setResult] = useState<{url: string; width: number; height: number} | null>();
 useEffect(() => {
  if (!allowed) return;
  let version = 0, url: string | undefined;
  const refresh = async () => {
   const current = ++version;
   try {
    const diagram = await renderDiagram(source);
    if (current !== version) return;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(diagram.image);
    setResult({url, width: diagram.width, height: diagram.height});
   } catch {if (current === version) setResult(null);}
  };
  const observer = new MutationObserver(refresh);
  observer.observe(document.documentElement, {attributes: true, attributeFilter: ['class']});
  void refresh();
  return () => {version++; observer.disconnect(); if (url) URL.revokeObjectURL(url);};
 }, [allowed, source]);
 if (!allowed || result === null) return <><p className="diagram-error">Diagram unavailable</p><pre><code>{source}</code></pre></>;
 return <div className="markdown-diagram" aria-busy={!result}>
  {result && <img alt="Mermaid diagram" width={result.width} height={result.height} src={result.url} onError={() => setResult(null)} />}
 </div>;
}
