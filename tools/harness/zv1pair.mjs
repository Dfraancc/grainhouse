#!/usr/bin/env node
// ZV1 pair: source = t3 graded (Convert S-Log3 -> Auto -> Skin); reference = raw t6 frame exported as a still and sent
// through the app's Match (matchTo). Metrics: skin hue, skin IRE and grey ΔE of the source at t3 vs the reference.
// Run:  node tools/harness/zv1pair.mjs [clip] [src_t=3] [ref_t=6]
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
const SRC = Number(process.argv[3] || 3), REF = Number(process.argv[4] || 6);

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
await page.waitForFunction(() => typeof skinStats === 'function' && typeof matchTo === 'function', null, {timeout: 60000});
await page.setInputFiles('#file', VIDEO);
await page.waitForFunction(() => video && !video.paused && video.currentTime > .3, null, {timeout: 30000});
await page.click('#playBtn');

const at = async t => { await page.evaluate(t => { video.currentTime = t; }, t); await page.waitForFunction(t => !video.seeking && Math.abs(video.currentTime - t) < .1, t, {timeout: 8000}).catch(() => {}); await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); };
// graded source frame at the current position (scope buffer): skin hue/IRE and grey ratios
const srcMetrics = () => page.evaluate(() => { const px = scopeNow(), s = skinStats(px), m = neutralMean(px);
  return {hue: s ? +s.hue.toFixed(1) : null, ire: s ? +s.ire.toFixed(1) : null, rg: [m[0]/m[1], m[2]/m[1]].map(v => +v.toFixed(3)), exp: +S.exp.toFixed(2), temp: +S.temp.toFixed(2), tint: +S.tint.toFixed(2), rot: +S.skinRot.toFixed(1)}; });
// reference still: the GRADED frame at REF (scope buffer, display-referred), exported as PNG (rows flipped to top-down)
const refFrame = () => page.evaluate(() => { const px = scopeNow(), c = document.createElement('canvas'); c.width = SW; c.height = SH;
  const x = c.getContext('2d'), im = x.createImageData(SW, SH);
  for(let y = 0; y < SH; y++) for(let i = 0; i < SW*4; i++) im.data[y*SW*4 + i] = Math.round(255*Math.min(1, Math.max(0, px[(SH-1-y)*SW*4 + i])));
  for(let i = 3; i < im.data.length; i += 4) im.data[i] = 255; x.putImageData(im, 0, 0); return c.toDataURL('image/png'); });
await at(SRC);
await page.click('button.tool[data-go="convert"]'); await page.selectOption('#input', {index: 2});
await page.click('button.tool[data-go="exposure"]'); await page.click('#aeBtn');
await page.click('button.tool[data-go="skin"]'); await page.click('#awbBtn');
await at(SRC); const before = await srcMetrics();
const ref = await page.evaluate(async url => { const img = new Image(); img.src = url; await img.decode();
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data, rp = Float32Array.from(d, v => v/255), s = skinStats(rp, c.width, c.height), m = neutralMean(rp);
  return {hue: s ? +s.hue.toFixed(1) : null, ire: s ? +s.ire.toFixed(1) : null, rg: [m[0]/m[1], m[2]/m[1]].map(v => +v.toFixed(3))}; }, await (async () => { await at(REF); return refFrame(); })());
// Match through the app's own path (matchTo takes a File)
const stillURL = await (async () => { await at(REF); return refFrame(); })();
await at(SRC); // Match grades the frame on screen: be back on the source frame
const matchRes = await page.evaluate(async url => { const b = await (await fetch(url)).blob(); const f = new File([b], 'ref.png', {type: 'image/png'});
  await matchTo(f); return document.querySelector('#toast').textContent; }, stillURL);
await at(SRC); const after = await srcMetrics();
const wrap = a => ((a % 360) + 540) % 360 - 180;
const diff = m => ({skinOffsetVsRef: m.hue == null || ref.hue == null ? null : +wrap(m.hue - ref.hue).toFixed(1),
  ireDiffVsRef: m.ire == null || ref.ire == null ? null : +(m.ire - ref.ire).toFixed(1),
  greyRatioErr: +(Math.abs(m.rg[0]-ref.rg[0]) + Math.abs(m.rg[1]-ref.rg[1])).toFixed(3)});
console.log(JSON.stringify({src: `t${SRC} graded`, ref: `t${REF} graded`, refMetrics: ref, toast: matchRes,
  before: {m: before, d: diff(before)}, after: {m: after, d: diff(after)}}, null, 1));
if(errors.length) console.log('page errors:', errors.slice(0, 5));
await browser.close(); server.close();
