import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { bakeCoverage } from './tools/bake-coverage';

// Single-page PWA. base './' so the built app also works when opened
// from a plain static folder or a sub-path, with no server config.
export default defineConfig({
  base: './',
  plugins: [{
    name: 'offline-shell',
    apply: 'build',
    enforce: 'post',
    async generateBundle(_, bundle) {
      const html = bundle['index.html'];
      if (html?.type !== 'asset') this.error('Missing offline entry page');
      // Change the worker on HTML-only releases too. Include lazy chunks
      // so the first photo, backup or export also works offline.
      const hash = createHash('sha256').update(html.source);
      for (const id of ['a', 'b']) {
        const fileName = `models/mannequin-${id}.glb`;
        const source = await bakeCoverage(readFileSync(new URL('./public/' + fileName, import.meta.url)));
        hash.update(source);
        this.emitFile({ type: 'asset', fileName, source });
      }
      const revision = hash.digest('hex');
      const assets = Object.keys(bundle).filter(path => path.startsWith('assets/')).sort();
      const worker = readFileSync(new URL('./public/sw.js', import.meta.url), 'utf8');
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: `// ${revision}\nself.appAssets = ${JSON.stringify(assets)};\n${worker}`,
      });
    },
  }],
});
