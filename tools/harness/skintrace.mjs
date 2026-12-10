#!/usr/bin/env node
// Trace autoSkin's iterations on one frame: skinHue, skinRot and measured skin hue at each step. Usage: node skintrace.mjs <frame>
import { createRequire } from 'node:module';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'tools/e2e/package.json'));
const { chromium } = require('playwright-core');
const server = http.createServer((req, res) => {
  const want = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if(!want.startsWith(ROOT) || !fs.existsSync(want) || fs.statSync(want).isDirectory()){ res.writeHead(404); return res.end(); }
  res.writeHead(200); fs.createReadStream(want).pipe(res); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({channel: 'chrome', headless: true});
const page = await (await browser.newContext({viewport: {width: 1600, height: 1000}})).newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, {waitUntil: 'load'});
await page.waitForFunction(() => typeof autoGrade === 'function', null, {timeout: 60000});
await page.setInputFiles('#file', path.resolve(process.argv[2]));
await page.waitForFunction(() => typeof scopeNow === 'function', null, {timeout: 15000}).catch(() => {});
await page.waitForTimeout(200);
const r = await page.evaluate(() => {
  const t = []; const m = tag => { const s = skinStats(scopeNow()); t.push({tag, skinRot: +S.skinRot.toFixed(2), skinHue: +(S.skinHue||0).toFixed(2), hue: s ? +s.hue.toFixed(2) : null, exp: +S.exp.toFixed(2), temp: +S.temp.toFixed(2), tint: +S.tint.toFixed(2)}); };
  Object.assign(S, {input: 0, tone: 0, exp: 0, temp: 0, tint: 0, skinRot: 0, skinSat: 1, contrast: 1});
  autoWB(); m('afterWB'); autoExposure(); m('afterExposure');
  const pull = h => clamp(h, SKIN_LINE-8, SKIN_LINE+8) - h;
  const s0 = skinStats(scopeNow()); S.skinRot = 0; S.skinSat = 1; S.skinHue = s0.hue; S.skinRot = clamp(pull(s0.hue), -30, 30); m('initial');
  for(let it=0; it<2; it++){ const s = skinStats(scopeNow()); if(s && S.skinRot) S.skinRot = clamp(S.skinRot + pull(s.hue), -30, 30); m('iter'+it); }
  highlightGuard(); m('guard'); return t; });
for(const x of r) console.log(JSON.stringify(x));
await browser.close(); server.close();
