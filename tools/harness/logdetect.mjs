#!/usr/bin/env node
// Log detection for name-less (Resolve hand-off) frames: runs the app's levels() on each extracted 720p PNG and
// applies the same rule as autoGrade (black <= .0001 && p1 >= 12). Input: a TSV of  label<TAB>frame-path lines.
// Frames are the owner's clips in scratch; they are never sent anywhere.
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'tools/e2e/package.json'));
const { chromium } = require('playwright-core');
const LIST = process.argv[2];
const TYPES = {'.html':'text/html', '.js':'text/javascript', '.png':'image/png', '.mjs':'text/javascript'};
const server = http.createServer((req, res) => {
  const want = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if(!want.startsWith(ROOT) || !fs.existsSync(want) || fs.statSync(want).isDirectory()){ res.writeHead(404); return res.end(); }
  res.writeHead(200, {'content-type': TYPES[path.extname(want)] || 'application/octet-stream'}); fs.createReadStream(want).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({channel: 'chrome', headless: true});
const page = await (await browser.newContext({viewport: {width: 1600, height: 1000}})).newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, {waitUntil: 'load'});
await page.waitForFunction(() => typeof levels === 'function' && typeof scopeNow === 'function', null, {timeout: 60000});
const rows = fs.readFileSync(LIST, 'utf8').trim().split('\n').map(l => l.split('\t'));
const out = [];
for(const [label, file, pos] of rows){
  const f = path.resolve(file);
  // Serve the frame: a direct file input load of a PNG, then read the scope levels with no file name in effect.
  await page.setInputFiles('#file', f);
  await page.waitForFunction(() => typeof scopeNow === 'function' && S.ready !== false, null, {timeout: 15000}).catch(() => {});
  await page.waitForTimeout(150);
  const lv = await page.evaluate(() => { const v = levels(scopeNow()); return {p1: v.p1, p99: v.p99, sat: v.sat, black: v.black}; });
  const pred = lv.black <= .0001 && lv.p1 >= 12;
  out.push({label, pos, pred, ...lv});
}
fs.writeFileSync(process.env.OUT || '/dev/stdout', JSON.stringify(out));
await browser.close(); server.close();
