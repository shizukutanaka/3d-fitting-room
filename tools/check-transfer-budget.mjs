#!/usr/bin/env node
// Verifies WORLD-CLASS.md M3: cold-start gzipped transfer <= 1 MB (1024 KiB).
// Run after `npm run build`.

import fs from 'node:fs';
import zlib from 'node:zlib';

const BUDGET_BYTES = 1024 * 1024;
const html = fs.readFileSync('dist/index.html', 'utf8');
const refs = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)].map((m) => `dist/${m[1]}`);

function report(name, raw, gzip) {
  console.log(`${name.padEnd(46)} raw ${(raw / 1024).toFixed(1).padStart(7)} KiB | gzip ${(gzip / 1024).toFixed(1).padStart(6)} KiB`);
}

function measure(f) {
  const b = fs.readFileSync(f);
  const g = zlib.gzipSync(b, { level: 9 }).length;
  report(f, b.length, g);
  return { raw: b.length, gzip: g };
}

const shared = ['dist/index.html', ...refs].map(measure);
for (const figure of ['a', 'b']) {
  const base = 'dist/models/mannequin-' + figure;
  const files = [...shared, measure(base + '.glb'), measure(base + '-normal.webp'), measure(base + '-ao.webp')];
  const raw = files.reduce((sum, f) => sum + f.raw, 0);
  const gzip = files.reduce((sum, f) => sum + f.gzip, 0);
  report(`TOTAL COLD START ${figure} (M3 <= 1024 KiB)`, raw, gzip);
  if (gzip > BUDGET_BYTES) {
    console.error(`FAIL: figure ${figure} cold-start gzipped transfer (${gzip} B) exceeds M3 1 MiB budget (${BUDGET_BYTES} B)`);
    process.exitCode = 1;
  }
}
if (!process.exitCode) console.log('PASS: cold-start transfer within M3 1 MiB budget for both figures');
