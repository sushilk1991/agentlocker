import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, {type Components} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { common, createLowlight } from 'lowlight';
import type { Element, Root } from 'hast';
import { Image as ImageIcon, List } from 'lucide-react';
import { Diagram } from './markdown-diagram';
import 'katex/dist/katex.min.css';
import './markdown.css';

const highlighter = createLowlight(common);
function formatBlocks() {
 return (tree: Root, file: {value: unknown}) => {
  const source = String(file.value);
  function walk(node: Element | Root) {
   for (const child of node.children) {
    if (child.type !== 'element') continue;
    const first = child.children[0];
    if (first?.type === 'element' && first.tagName === 'code') {
     const classes = String(first.properties.className);
     const code = first.children[0];
     const language = /^language-([\w+-]+)$/.exec(classes)?.[1];
     if (child.tagName === 'pre' && language && highlighter.registered(language) &&
         code?.type === 'text' && code.value.length <= 32_768) {
      // Lowlight returns syntax tokens as nodes. Never interpolate code into HTML.
      first.children = highlighter.highlight(language, code.value).children.filter(node => node.type !== 'doctype');
      first.properties.className = ['hljs', classes];
      continue;
     }
     // remark-math treats $$ as inline when both delimiters share a line.
     if (child.tagName === 'p' && child.children.length === 1 && classes.includes('math-inline') &&
         source.startsWith('$$', first.position?.start.offset)) first.properties.className = ['language-math', 'math-display'];
    }
    walk(child);
   }
  }
  walk(tree);
 };
}

function safeUrl(value: string) {
 try {
  const url = new URL(value, 'https://locker.invalid/');
  if (!url.username && !url.password && ['https:', 'http:', 'mailto:'].includes(url.protocol)) return value;
 } catch { /* Keep the label of a malformed URL. */ }
 return '';
}
function RemoteImage({src, alt}: {src: string; alt: string}) {
 const [loaded, setLoaded] = useState(false);
 if (!/^https:\/\//i.test(src)) return <span>{alt || 'Image unavailable'}</span>;
 if (!loaded) return <button type="button" className="load-image" title={src} onClick={event => {
  // An image can itself be a link. Loading it must not also follow that link.
  event.preventDefault(); setLoaded(true);
 }}>
  <ImageIcon size={16} />Load image from {new URL(src).host}{alt && ' · ' + alt}
 </button>;
 return <img src={src} alt={alt} width={720} height={320} referrerPolicy="no-referrer" />;
}

const components: Components = {
 a: ({href, children}) => href
  ? <a href={href} title={href} rel="noopener noreferrer" target={href.startsWith('#') ? undefined : '_blank'}>{children}</a>
  : <>{children}</>,
 img: ({src, alt}) => <RemoteImage key={String(src)} src={typeof src === 'string' ? src : ''} alt={alt ?? ''} />,
 pre: ({node, children}) => {
  const code = node?.children[0];
  if (code?.type === 'element' && String(code.properties.className) === 'language-mermaid' && code.children[0]?.type === 'text') {
   const source = code.children[0].value;
   return <Diagram key={source} source={source} />;
  }
  return <pre>{children}</pre>;
 },
 table: ({children}) => <div className="markdown-table"><table>{children}</table></div>,
};

export default function Markdown({text}: {text: string}) {
 const body = useRef<HTMLDivElement>(null);
 const [headings, setHeadings] = useState<HTMLElement[]>([]), [show, setShow] = useState(true);
 const content = useMemo(() => <ReactMarkdown skipHtml urlTransform={safeUrl} components={components}
  remarkPlugins={[remarkGfm, remarkMath]}
  rehypePlugins={[formatBlocks, [rehypeKatex, {trust: false, maxExpand: 300, maxSize: 12, strict: 'ignore'}]]}>
  {text}
 </ReactMarkdown>, [text]);
 useLayoutEffect(() => {
  setHeadings(Array.from(body.current!.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')));
 }, [text]);
 return <div className="markdown-view">
  <div className="markdown-layout">
   {!!headings.length && <nav className="markdown-outline" aria-label="Document outline">
    <button aria-expanded={show} onClick={() => setShow(!show)}><List size={16} />Outline</button>
    {show && <div>{headings.map((heading, i) => <button key={i} onClick={() => {
     heading.tabIndex = -1; heading.focus({preventScroll: true});
     heading.scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
    }}>{heading.textContent}</button>)}</div>}
   </nav>}
   <div ref={body} className="markdown-body">{content}</div>
  </div>
 </div>;
}
