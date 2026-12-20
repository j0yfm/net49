// Builds dist-single/index.html: one self-contained file (CSS, app and worklet inlined).
// Used for previews/hosts that cannot serve separate files. GitHub Pages uses the normal dist/ build.
import fs from 'node:fs';
import path from 'node:path';

const dist = 'dist';
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const assets = fs.readdirSync(path.join(dist, 'assets'));
const read = (f) => fs.readFileSync(path.join(dist, 'assets', f), 'utf8').replace(/\n?\/\/# sourceMappingURL=.*$/m, '');
const css = read(assets.find((f) => f.endsWith('.css')));
const app = read(assets.find((f) => f.startsWith('index-') && f.endsWith('.js')));
const worklet = read(assets.find((f) => f.startsWith('processor-') && f.endsWith('.js')));
const safe = (s) => s.replace(/<\/script/gi, '<\\/script');
let out = html
  .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`)
  .replace(/<script type="module" crossorigin src="[^"]*"><\/script>/, () =>
    `<script>window.__NET49_WORKLET_SOURCE__ = ${safe(JSON.stringify(worklet))};</script>\n<script type="module">${safe(app)}</script>`);
if (out.includes('src="./assets')) throw new Error('inlining failed');
fs.mkdirSync('dist-single', { recursive: true });
fs.writeFileSync('dist-single/index.html', out);
console.log(`dist-single/index.html ${(out.length / 1024).toFixed(0)} kB`);
