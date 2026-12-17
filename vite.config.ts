import { defineConfig } from 'vite';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cpSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  root: 'web',
  resolve: { alias: { '@': fileURLToPath(new URL('./web/src', import.meta.url)) } },
  publicDir: false,
  plugins: [react(), tailwindcss(), {
    name: 'local-pdf-resources',
    writeBundle({dir}) {
      for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
        cpSync(new URL('./node_modules/pdfjs-dist/' + folder, import.meta.url), dir + '/assets/pdfjs/' + folder,
          {recursive: true, filter: source => !source.endsWith('.wasm')});
      }
    },
  }, {
    name: 'local-pdf-resources',
    generateBundle() {
      // PDF.js looks up these files by name, including the non-WASM JPX decoder.
      for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
        const source = new URL('./node_modules/pdfjs-dist/' + folder + '/', import.meta.url);
        for (const name of readdirSync(source)) {
          if (name.endsWith('.wasm')) continue;
          this.emitFile({type: 'asset', fileName: 'assets/pdfjs/' + folder + '/' + name, source: readFileSync(new URL(name, source))});
        }
      }
    },
  }, {
    name: 'sonner-csp-nonce',
    transform(code, id) {
      if (!/sonner[/\\]dist[/\\]index\.mjs$/.test(id)) return;
      const marker = "style.type = 'text/css'";
      if (!code.includes(marker)) throw new Error('Review Sonner CSP integration after upgrading.');
      return code.replace(marker, marker + "; style.nonce = document.querySelector('meta[name=csp-nonce]')?.content || ''");
    },
  }],
  // Small KaTeX fonts must remain same-origin resources under font-src.
  build: { assetsInlineLimit: 0, outDir: '../dist-web', emptyOutDir: true, assetsInlineLimit: 0 },
});
