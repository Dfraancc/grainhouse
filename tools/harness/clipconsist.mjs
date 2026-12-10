#!/usr/bin/env node
// Clip consistency: runs autoGrade() at 3 timestamps of each video (20/50/80 %) and records the grade it picks.
// Usage: node tools/harness/clipconsist.mjs <list.txt> <out.json>   (list = one video path per line; footage never leaves this machine)
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'tools/e2e/package.json'));
const { chromium } = require('playwright-core');
const [LIST, OUT] = process.argv.slice(2);
const TYPES = {'.html':'text/html', '.js':'text/javascript'};
const server = http.createServer((req, res) => {
  const want = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if(!want.startsWith(ROOT) || !fs.existsSync(want) || fs.statSync(want).isDirectory()){ res.writeHead(404); return res.end(); }
  res.writeHead(200, {'content-type': TYPES[path.extname(want)] || 'application/octet-stream'}); fs.createReadStream(want).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required']});
const page = await (await browser.newContext({viewport: {width: 1600, height: 1000}})).newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, {waitUntil: 'load'});
await page.waitForFunction(() => typeof autoGrade === 'function', null, {timeout: 60000});
const files = fs.readFileSync(LIST, 'utf8').split('\n').map(s => s.trim()).filter(Boolean);
const results = [];
for(const f of files){
  const rec = {file: path.basename(f), runs: []};
  try {
    await page.setInputFiles('#file', path.resolve(f));
    await page.waitForFunction(() => !!video && video.readyState >= 2 && video.duration > 0, null, {timeout: 60000});
    const dur = await page.evaluate(() => video.duration);
    for(const p of [.2, .5, .8]){
      await page.evaluate(t => { video.currentTime = t; }, dur*p);
      await page.waitForFunction(t => !video.seeking && Math.abs(video.currentTime - t) < .2, dur*p, {timeout: 15000}).catch(() => {});
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const g = await page.evaluate(async () => { const r = await autoGrade(); return {summary: r.summary, profile: r.profile, temp: +S.temp.toFixed(3), tint: +S.tint.toFixed(3), exp: +S.exp.toFixed(3), skinRot: +S.skinRot.toFixed(2), contrast: S.contrast}; });
      rec.runs.push({pos: p, ...g});
    }
  } catch(e){ rec.error = String(e.message || e).slice(0, 200); }
  results.push(rec);
  fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
  console.log(`${results.length}/${files.length} ${rec.file} ${rec.error ? 'ERR' : rec.runs.map(r => `${r.temp}/${r.tint}/${r.exp}/${r.skinRot}`).join(' ')}`);
}
await browser.close(); server.close();
