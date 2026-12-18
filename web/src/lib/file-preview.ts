import { useQuery } from '@tanstack/react-query';
import type { FileEntry } from './api';
import { useSession } from './session';
import { hash } from './review';

export const previewLimit = 1024 * 1024;
export function fileKind(path: string, type: string | null) {
 if (/\.(md|markdown)$/i.test(path)) return 'markdown';
 if (/\.pdf$/i.test(path)) return 'pdf';
 if (/\.(png|jpg|jpeg|gif|webp|avif|svg)$/i.test(path)) return 'image';
 if (/\.html?$/i.test(path)) return 'html';
 if (/\.[ct]sv$/i.test(path)) return 'table';
 if (/\.json$/i.test(path)) return 'json';
 if (/\.(txt|tsx?|jsx?|mjs|cjs|py|go|rs|css|ya?ml|toml|sh|sql|xml|rb|java|kt|swift|[ch](pp)?|cs|php|log|ini|conf|diff|patch|jsonl)$/i.test(path) || /^text\//i.test(type ?? '')) return 'text';
 return 'binary';
}

// Don't replace a UTF-8 character split by the preview boundary, or silently
// discard the BOM in the editor and diff.
export function previewText(bytes: Uint8Array) {
 return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})
  .decode(bytes.subarray(0, previewLimit), {stream: bytes.length > previewLimit});
}

export function useFileBytes(path: string, source?: Pick<FileEntry, 'revision' | 'hash' | 'length'>) {
 const {api} = useSession();
 return useQuery({
  queryKey: ['file-content', path, source?.revision, source?.hash], gcTime: 0, staleTime: Infinity,
  enabled: !!source?.hash,
  queryFn: async ({signal}) => {
   const blob = await api.fileDownload(path, source!.revision, signal);
   const bytes = new Uint8Array(await blob.arrayBuffer());
   if (bytes.length !== source!.length || await hash(bytes) !== source!.hash)
    throw new Error('The content does not match this revision. Reload the folder.');
   signal.throwIfAborted();
   return bytes;
  },
 });
}

export const format = (file: FileEntry) => fileKind(file.path, file.media_type);
export const extension = (path: string) => path.split('.').at(-1)!.toLowerCase();
export const delta = (value: number) => (value < 0 ? '−' : '+') + Math.abs(value).toLocaleString() + ' B';
