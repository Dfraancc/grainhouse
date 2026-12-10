#!/usr/bin/env node
// Auto grade of videos with a chosen index.html: prints per clip the grade (temp, tint, exp, skinRot) and the time.
// Usage: node tools/harness/gradecompare.mjs <index.html> <list.txt> <out.json>
import { createRequire } from 'node:module';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'tools/e2e/package.json'));
const { chromium } = require('playwright-core');
const [INDEX, LIST, OUT] = process.argv.slice(2);
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if(u === '/index.html'){ res.writeHead(200, {'content-type': 'text/html'}); return fs.createReadStream(path.resolve(INDEX)).pipe(res); }
  const want = path.join(ROOT, u);
  if(!want.startsWith(ROOT) || !fs.existsSync(want) || fs.statSync(want).isDirectory()){ res.writeHead(404); return res.end(); }
  res.writeHead(200); fs.createReadStream(want).pipe(res); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required']});
const page = await (await browser.newContext({viewport: {width: 1600, height: 1000}})).newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, {waitUntil: 'load'});
await page.waitForFunction(() => typeof autoGrade === 'function', null, {timeout: 60000});
const files = fs.readFileSync(LIST, 'utf8').split('\n').map(s => s.trim()).filter(Boolean);
const out = [];
for(const f of files){
  await page.setInputFiles('#file', path.resolve(f));
  await page.waitForFunction(() => !!video && video.readyState >= 2 && video.duration > 0, null, {timeout: 60000});
  await page.waitForTimeout(300);
  const r = await page.evaluate(async () => { const t = performance.now(); const g = await autoGrade(); const ms = Math.round(performance.now() - t);
    return {ms, temp: +S.temp.toFixed(3), tint: +S.tint.toFixed(3), exp: +S.exp.toFixed(3), skinRot: +S.skinRot.toFixed(2), skinHue: +(S.skinHue||0).toFixed(2), profile: g.profile}; });
  out.push({file: path.basename(f), ...r});
  console.log(JSON.stringify({file: path.basename(f), ...r}));
}
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
await browser.close(); server.close();
