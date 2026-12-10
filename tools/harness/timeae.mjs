#!/usr/bin/env node
// Timing: autoBase() cost per call on the loaded source, and autoGrade() total on a video. Usage: node timeae.mjs <video>
import { createRequire } from 'node:module';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'tools/e2e/package.json'));
const { chromium } = require('playwright-core');
const server = http.createServer((req, res) => { const want = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if(!want.startsWith(ROOT) || !fs.existsSync(want) || fs.statSync(want).isDirectory()){ res.writeHead(404); return res.end(); }
  res.writeHead(200, {'content-type': want.endsWith('.js') ? 'text/javascript' : 'text/html'}); fs.createReadStream(want).pipe(res); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required']});
const page = await (await browser.newContext({viewport: {width: 1600, height: 1000}})).newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, {waitUntil: 'load'});
await page.waitForFunction(() => typeof autoGrade === 'function', null, {timeout: 60000});
await page.setInputFiles('#file', path.resolve(process.argv[2]));
await page.waitForFunction(() => !!video && video.readyState >= 2 && video.duration > 0, null, {timeout: 60000});
const r = await page.evaluate(async () => {
  const T = f => { const t = performance.now(); f(); return Math.round(performance.now() - t); };
  const parts = {exposure: T(autoExposure), wb: T(autoWB), balance: T(balanceToSkin), skin: T(() => autoSkin()), guard: T(highlightGuard)};
  const t1 = performance.now(); autoBase(); const base = performance.now() - t1;
  const t2 = performance.now(); await autoGrade(); const grade = performance.now() - t2;
  const t3 = performance.now(); for(const p of [.1,.3,.5,.7,.9]) await seekFrame(p*video.duration); const seekMs = Math.round(performance.now() - t3);
  const t4 = performance.now(); await autoBaseVideo(); const vb = Math.round(performance.now() - t4);
  return {scope: [SW, SH], seek5Ms: seekMs, autoBaseVideoMs: vb, parts, autoBaseMs: Math.round(base), autoGradeMs: Math.round(grade)}; });
console.log(JSON.stringify(r));
await browser.close(); server.close();
