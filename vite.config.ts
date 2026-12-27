import { defineConfig, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { bakeCoverage } from './tools/bake-coverage';

// Single-page PWA. base './' so the built app also works when opened
// from a plain static folder or a sub-path, with no server config.
export default defineConfig({
  base: './',
  plugins: [offlineShell()],
});

function offlineShell(): Plugin {
  const models = new Map<string, Buffer>();
  let modelQuery = '';
  return {
    name: 'offline-shell',
    enforce: 'post',
    async config(_, { command }) {
      if (command !== 'build') return { define: { 'import.meta.env.MODEL_QUERY': '""' } };
      // Version the exact bytes served, independently of app-only releases.
      const hash = createHash('sha256');
      for (const id of ['a', 'b']) {
        for (const suffix of ['.glb', '-normal.webp', '-ao.webp']) {
          const fileName = `models/mannequin-${id}${suffix}`;
          const raw = readFileSync(new URL('./public/' + fileName, import.meta.url));
          const source = suffix === '.glb' ? await bakeCoverage(raw) : raw;
          models.set(fileName, source);
          hash.update(source);
        }
      }
      modelQuery = '?v=' + hash.digest('hex').slice(0, 24);
      return { define: { 'import.meta.env.MODEL_QUERY': JSON.stringify(modelQuery) } };
    },
    generateBundle(_, bundle) {
      const html = bundle['index.html'];
      if (html?.type !== 'asset') this.error('Missing offline entry page');
      // Change the worker on HTML-only releases too. Include lazy chunks
      // so the first photo, backup or export also works offline.
      const revision = createHash('sha256').update(html.source).digest('hex');
      for (const [fileName, source] of models) this.emitFile({ type: 'asset', fileName, source });
      const assets = Object.keys(bundle).filter(path => path.startsWith('assets/')).sort();
      const worker = readFileSync(new URL('./public/sw.js', import.meta.url), 'utf8');
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: `// ${revision}\nself.appAssets = ${JSON.stringify(assets)};\nself.modelQuery = ${JSON.stringify(modelQuery)};\n${worker}`,
      });
    },
  };
}
