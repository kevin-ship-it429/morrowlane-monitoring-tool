// Builds the deployable site into dist/.
// Scripts and the stylesheet are copied to dist/assets/ with a content hash in
// the file name (e.g. app.3f9c1a2b7d.js), and index.html is rewritten to point
// at them. Because a changed file gets a new name, _headers can cache assets/
// for a year while index.html is always revalidated.
// Run: node build.js   (no dependencies)
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = __dirname;
const out = path.join(root, 'dist');
const ASSETS = ['config.js', 'js/data.js', 'js/metrics.js', 'js/chart.js', 'js/app.js', 'styles.css'];
const COPY = ['_headers', 'robots.txt', 'favicon.svg'];

// Empty dist/ rather than deleting it (Windows refuses to delete a folder that is open somewhere).
fs.mkdirSync(out, { recursive: true });
for (const name of fs.readdirSync(out)) fs.rmSync(path.join(out, name), { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'assets'), { recursive: true });

let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
for (const rel of ASSETS) {
  const body = fs.readFileSync(path.join(root, rel));
  const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 10);
  const ext = path.extname(rel);
  const name = `${path.basename(rel, ext)}.${hash}${ext}`;
  fs.writeFileSync(path.join(out, 'assets', name), body);
  const attr = ext === '.css' ? 'href' : 'src';
  const ref = `${attr}="${rel}"`;
  if (html.split(ref).length !== 2) throw new Error(`index.html should reference ${rel} exactly once`);
  html = html.replace(ref, `${attr}="assets/${name}"`);
  console.log(`${rel} -> assets/${name}`);
}
fs.writeFileSync(path.join(out, 'index.html'), html);
for (const rel of COPY) fs.copyFileSync(path.join(root, rel), path.join(out, rel));
console.log(`Built ${ASSETS.length} assets + index.html, ${COPY.join(', ')} into dist/`);
