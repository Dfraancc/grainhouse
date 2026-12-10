#!/usr/bin/env node
// Skin hue error after each step of the single-frame grade (autoBase order, then contrast). Input TSV: group, frame, id.
import { createRequire } from 'node:module';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'tools/e2e/package.json'));
const { chromium } = require('playwright-core');
const [LIST, OUT] = process.argv.slice(2);
const server = http.createServer((req, res) => {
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
  const r = await page.evaluate(() => {
    const err = () => { const s = skinStats(scopeNow()); if(!s) return null; return +Math.abs(((s.hue - 123 + 540) % 360) - 180).toFixed(1); };
    Object.assign(S, {input: 0, tone: 0, exp: 0, temp: 0, tint: 0, skinRot: 0, skinSat: 1, contrast: 1});
    const st = {};
    autoExposure(); st.exposure = err();
    autoWB(); st.wb = err();
    balanceToSkin(); st.balance = err();
    autoSkin(); st.skin = err();
    highlightGuard(); st.guard = err();
    const flat = levels(scopeNow()); if(flat.p98 - flat.p2 < 55) S.contrast = 1.12; st.contrast = err(); st.flatContrast = flat.p98 - flat.p2 < 55;
    st.exp = +S.exp.toFixed(2); st.rot = +S.skinRot.toFixed(1); return st; });
  out.push({group, id, ...r});
}
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
await browser.close(); server.close();
