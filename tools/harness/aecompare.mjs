#!/usr/bin/env node
// Exposure before/after: runs the current autoExposure() and the HEAD version (copied into the page) on each frame
// from a list (label<TAB>frame-path). Prints per-frame exp for both. Frames stay local.
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'tools/e2e/package.json'));
const { chromium } = require('playwright-core');
const [LIST, OUT, HEAD] = process.argv.slice(2);
const OLD_AE = fs.readFileSync(HEAD, 'utf8').match(/function autoExposure\(\)\{[\s\S]*?\n\}\n/)[0];
const server = http.createServer((req, res) => {
  const want = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if(!want.startsWith(ROOT) || !fs.existsSync(want) || fs.statSync(want).isDirectory()){ res.writeHead(404); return res.end(); }
  res.writeHead(200, {'content-type': want.endsWith('.js') ? 'text/javascript' : want.endsWith('.html') ? 'text/html' : 'application/octet-stream'}); fs.createReadStream(want).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({channel: 'chrome', headless: true});
const page = await (await browser.newContext({viewport: {width: 1600, height: 1000}})).newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, {waitUntil: 'load'});
await page.waitForFunction(() => typeof autoExposure === 'function', null, {timeout: 60000});
await page.evaluate(src => { window.oldAutoExposure = (new Function(`${src}; return autoExposure;`))(); }, OLD_AE);
const rows = fs.readFileSync(LIST, 'utf8').trim().split('\n').map(l => l.split('\t'));
const out = [];
for(const [label, file] of rows){
  await page.setInputFiles('#file', path.resolve(file));
  await page.waitForFunction(() => typeof scopeNow === 'function', null, {timeout: 15000}).catch(() => {});
  await page.waitForTimeout(150);
  const r = await page.evaluate(() => {
    const save = {...S}; S.exp = 0; autoExposure(); const nw = S.exp, sk = skinStats(scopeNow());
    const skin = sk ? {ire: +sk.ire.toFixed(1), hue: +sk.hue.toFixed(1)} : null;
    S.exp = 0; oldAutoExposure(); const od = S.exp; Object.assign(S, save); return {nw, od, skin}; });
  out.push({label, file: path.basename(file), ...r});
}
fs.writeFileSync(OUT, JSON.stringify(out));
await browser.close(); server.close();
