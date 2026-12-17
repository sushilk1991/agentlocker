import { useMemo } from 'react';
import DOMPurify from 'dompurify';
import { stripStyles } from './passive';

// Strip navigation, active elements and all resource URLs before attaching
// anything to the scriptless, opaque-origin frame. Its CSP also blocks fetches.
export default function HtmlViewer({text}: {text: string}) {
 const source = useMemo(() => {
  const content = DOMPurify.sanitize(stripStyles(text), {
   ALLOWED_TAGS: ['article','aside','blockquote','br','caption','code','dd','del','details','div','dl','dt',
    'em','figcaption','figure','footer','h1','h2','h3','h4','h5','h6','header','hr','i','b','ins','kbd','li',
    'main','mark','ol','p','pre','s','section','small','span','strong','sub','summary','sup','table','tbody',
    'td','tfoot','th','thead','tr','ul','a','time'],
   ALLOWED_ATTR: ['colspan','rowspan','lang','dir','open','start'], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  });
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'">' +
   '<meta name="color-scheme" content="light dark">' + content;
 }, [text]);
 return <iframe className="html-preview" title="HTML preview" sandbox="" referrerPolicy="no-referrer" srcDoc={source} />;
}
