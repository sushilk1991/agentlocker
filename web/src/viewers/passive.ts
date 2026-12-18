import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';

// Even detached browser parsers can apply CSS before DOMPurify gets to
// remove it. Parse without a DOM first. The renderer still must sanitize
// against its own allowlist before displaying the result.
export function stripStyles(source: string) {
 const tree = parseFragment(source);
 function clean(parent: DefaultTreeAdapterTypes.ParentNode, depth: number) {
  if (depth > 128) throw new RangeError('Markup is too deeply nested.');
  parent.childNodes = parent.childNodes.filter(node => {
   if (!('tagName' in node)) return node.nodeName === '#text';
   if (/^(style|link|script|template|noscript|iframe|object|embed|meta|base)$/i.test(node.tagName)) return false;
   node.attrs = node.attrs.filter(attr => !/^(style|src|srcset|href|poster|background|on.*)$/i.test(attr.name));
   clean(node, depth + 1);
   return true;
  });
 }
 clean(tree, 0);
 return serialize(tree);
}
