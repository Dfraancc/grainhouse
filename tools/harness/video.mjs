#!/usr/bin/env node
// S-Log3 clip through the app: Convert (S-Log3), then Auto exposure, then Auto balance + skin. Skin angle/IRE per frame.
// Run:  node tools/harness/video.mjs [clip.mp4] [t1,t2,...]   (default clip: ~/Downloads/8 Bit Footage SLOG3 Sony ZV1!.mp4)
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'tools/e2e/package.json'));
const { chromium } = require('playwright-core');
const VIDEO = process.argv[2] || path.join(os.homedir(), 'Downloads/8 Bit Footage SLOG3 Sony ZV1!.mp4');
const TIMES = (process.argv[3] || '1,3,6').split(',').map(Number);

const TYPES = {'.html':'text/html', '.js':'text/javascript', '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg'};
const server = http.createServer((req, res) => {
  const want = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if(!want.startsWith(ROOT) || !fs.existsSync(want) || fs.statSync(want).isDirectory()){ res.writeHead(404); return res.end(); }
  res.writeHead(200, {'content-type': TYPES[path.extname(want)] || 'application/octet-stream'}); fs.createReadStream(want).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required']});
const page = await (await browser.newContext({viewport: {width: 1600, height: 1000}})).newPage();
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, {waitUntil: 'load'});
await page.waitForFunction(() => typeof skinStats === 'function' && typeof autoBase === 'function', null, {timeout: 60000});
await page.setInputFiles('#file', VIDEO);
await page.waitForFunction(() => video && !video.paused && video.currentTime > .3, null, {timeout: 30000});
await page.click('#playBtn'); // pause

// measure the graded frame at the current position: skin hue/IRE, grey-chip error, clipped share
const measure = () => page.evaluate(async () => {
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const px = scopeNow(), s = skinStats(px), m = neutralMean(px);
  let clip = 0; for(let i = 0; i < px.length; i += 4) if(Math.max(px[i], px[i+1], px[i+2]) >= .995) clip++;
  const wrap = a => ((a % 360) + 540) % 360 - 180;
  return {t: +video.currentTime.toFixed(2), skinOff: s ? +wrap(s.hue - 123).toFixed(1) : null, skinIRE: s ? +s.ire.toFixed(1) : null,
    greyErr: +(Math.abs(m[0]/m[1]-1) + Math.abs(m[2]/m[1]-1)).toFixed(3), clipPct: +(100*clip/(px.length/4)).toFixed(2),
    exp: +S.exp.toFixed(2), temp: +S.temp.toFixed(2), tint: +S.tint.toFixed(2), skinRot: +S.skinRot.toFixed(1)};
});
const at = async t => { await page.evaluate(t => { video.currentTime = t; }, t); await page.waitForFunction(t => !video.seeking && Math.abs(video.currentTime - t) < .1, t, {timeout: 8000}).catch(() => {}); };
const out = {};
for(const t of TIMES){ await at(t); out[`t${t}_raw`] = await measure(); }
await page.click('button.tool[data-go="convert"]'); await page.selectOption('#input', {index: 2}); // S-Log3
for(const t of TIMES) { await at(t); out[`t${t}_convert`] = await measure(); }
await page.click('button.tool[data-go="exposure"]'); await page.click('#aeBtn');
for(const t of TIMES) { await at(t); out[`t${t}_auto`] = await measure(); }
await page.click('button.tool[data-go="skin"]'); await page.click('#awbBtn');
for(const t of TIMES) { await at(t); out[`t${t}_skin`] = await measure(); }
console.log(JSON.stringify(out, null, 1));
if(errors.length) console.log('page errors:', errors.slice(0, 5));
await browser.close(); server.close();
