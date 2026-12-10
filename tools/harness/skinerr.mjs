#!/usr/bin/env node
// Skin hue error after Auto grade. Input TSV: group<TAB>frame-path. For each frame: load, autoGrade(), then the skin
// patch hue (skinStats on the graded scope) vs the 123 degree skin line. Prints per-frame and per-group worst/median.
import { createRequire } from 'node:module';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'tools/e2e/package.json'));
const { chromium } = require('playwright-core');
const [LIST, OUT] = process.argv.slice(2);
const server = http.createServer((req, res) => {
  if(process.env.GH_INDEX && req.url.split('?')[0] === '/index.html'){ res.writeHead(200); return fs.createReadStream(process.env.GH_INDEX).pipe(res); }
  const want = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if(!want.startsWith(ROOT) || !fs.existsSync(want) || fs.statSync(want).isDirectory()){ res.writeHead(404); return res.end(); }
  res.writeHead(200); fs.createReadStream(want).pipe(res); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({channel: 'chrome', headless: true});
const page = await (await browser.newContext({viewport: {width: 1600, height: 1000}})).newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, {waitUntil: 'load'});
await page.waitForFunction(() => typeof autoGrade === 'function', null, {timeout: 60000});
const rows = fs.readFileSync(LIST, 'utf8').trim().split('\n').map(l => l.split('\t'));
const out = [];
for(const [group, f, id] of rows){
  await page.setInputFiles('#file', path.resolve(f));
  await page.waitForFunction(() => typeof scopeNow === 'function', null, {timeout: 15000}).catch(() => {});
  await page.waitForTimeout(200);
  const r = await page.evaluate(async () => {
    await autoGrade(); const s = skinStats(scopeNow());
    if(!s) return {skin: false};
    const off = ((s.hue - 123 + 540) % 360) - 180;
    return {skin: true, hue: +s.hue.toFixed(1), err: +Math.abs(off).toFixed(1), ire: +s.ire.toFixed(1), exp: +S.exp.toFixed(2), rot: +S.skinRot.toFixed(1)}; });
  out.push({group, id, ...r});
}
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
await browser.close(); server.close();
