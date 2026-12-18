import { useEffect, useRef, useState, type Ref } from 'react';
import { Minus, Plus } from 'lucide-react';
import { delta, extension } from '../lib/file-preview';

type Backdrop = 'Light' | 'Dark' | 'Checkerboard';
function Controls({value, set}: {value: Backdrop; set: (v: Backdrop) => void}) {
 return <select className="backdrop-select" aria-label="Backdrop" value={value} onChange={e => set(e.target.value as Backdrop)}>
  <option>Light</option><option>Dark</option><option>Checkerboard</option>
 </select>;
}

function Picture({bytes, path, label, backdrop, zoom, image}: {
 bytes: Uint8Array; path: string; label?: string; backdrop: Backdrop; zoom?: number; image?: Ref<HTMLImageElement>;
}) {
 const [url, setUrl] = useState(''), [size, setSize] = useState({width: 0, height: 0}), [failed, setFailed] = useState(false);
 useEffect(() => {
  const ext = extension(path), type = ext === 'svg' ? 'svg+xml' : ext === 'jpg' ? 'jpeg' : ext;
  // A scriptless image context, even for SVG. Never put file markup in the DOM.
  const src = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], {type: 'image/' + type}));
  setUrl(src);
  return () => URL.revokeObjectURL(src);
 }, [bytes, path]);
 return <figure>
  <figcaption>{label && <strong>{label} · </strong>}{size.width > 0 && <>{size.width} × {size.height} · </>}{bytes.length.toLocaleString()} B</figcaption>
  {failed ? <p>Image unavailable. Download the original to inspect it.</p> :
   <div className="image-stage" data-backdrop={backdrop}>
    {url && <img ref={image} src={url} alt={path.split('/').at(-1)} width={size.width} height={size.height}
     style={zoom && size.width ? {width: size.width * zoom / 100, maxWidth: 'none', maxHeight: 'none'} : undefined}
     onError={() => setFailed(true)} onLoad={e => setSize({width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight})} />}
   </div>}
 </figure>;
}
export default function ImageViewer({path, bytes}: {path: string; bytes: Uint8Array}) {
 const [zoom, setZoom] = useState<number>(), [backdrop, setBackdrop] = useState<Backdrop>('Checkerboard');
 const image = useRef<HTMLImageElement>(null);
 function step(factor: number) {
  const img = image.current;
  if (!img?.naturalWidth) return;
  // Fit can be much smaller than 100%. Step from the actual rendered scale.
  const scale = zoom ?? 100 * Math.min(img.clientWidth / img.naturalWidth, img.clientHeight / img.naturalHeight);
  setZoom(Math.min(400, Math.max(Math.min(1, scale), scale * factor)));
 }
 return <>
  <div className="reader-tools">
   <button aria-pressed={!zoom} onClick={() => setZoom(undefined)}>Fit</button>
   <button aria-pressed={zoom === 100} onClick={() => setZoom(100)}>100%</button>
   <button aria-label="Zoom out" disabled={zoom !== undefined && zoom <= 1} onClick={() => step(0.8)}><Minus size={16} /></button>
   <button aria-label="Zoom in" disabled={zoom === 400} onClick={() => step(1.25)}><Plus size={16} /></button>
   {zoom && zoom !== 100 && <span>{Math.round(zoom)}%</span>}<Controls value={backdrop} set={setBackdrop} />
  </div>
  <Picture {...{path, bytes, backdrop, zoom, image}} />
 </>;
}
export function ImageComparison({path, before, after, from, to}: {
 path: string; before: Uint8Array; after: Uint8Array; from: string; to: string;
}) {
 const [backdrop, setBackdrop] = useState<Backdrop>('Checkerboard');
 return <>
  <div className="reader-tools">{delta(after.length - before.length)}<Controls value={backdrop} set={setBackdrop} /></div>
  <div className="image-pair"><Picture bytes={before} path={path} backdrop={backdrop} label={from} />
   <Picture bytes={after} path={path} backdrop={backdrop} label={to} /></div>
 </>;
}
