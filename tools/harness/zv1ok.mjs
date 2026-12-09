#!/usr/bin/env node
// ZV1 clip, autoBase at the grade frame with a chosen input profile (env INPUT, default 2 = S-Log3; 0 = Rec.709/none).
// Reports the skin patch's Oklab hue (perceptual; skin ~40-70, green-yellow > 85) and the Y'CbCr angle, per frame.
// Run:  INPUT=0 node tools/harness/zv1ok.mjs [clip.mp4] [grade_t] [t1,t2,...]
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
const GRADE_T = Number(process.argv[3] || 3);
const TIMES = (process.argv[4] || '1,3,6').split(',').map(Number);
const INPUT = Number(process.env.INPUT ?? 2);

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
await page.waitForFunction(() => typeof autoBase === 'function', null, {timeout: 60000});
await page.setInputFiles('#file', VIDEO);
await page.waitForFunction(() => video && !video.paused && video.currentTime > .3, null, {timeout: 30000});
await page.click('#playBtn');
const at = async t => { await page.evaluate(t => { video.currentTime = t; }, t); await page.waitForFunction(t => !video.seeking && Math.abs(video.currentTime - t) < .1, t, {timeout: 8000}).catch(() => {}); await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); };
// skin patch: linear mean of skin-weighted pixels around skinStats' patch centre -> Oklab hue, and the Y'CbCr angle
const measure = () => page.evaluate(() => {
  const px = scopeNow(), s = skinStats(px); if(!s) return {t: +video.currentTime.toFixed(2), skin: false};
  const dec = v => Math.pow(Math.min(Math.max(v, 0), 1), 2.4), R = Math.round(Math.min(SW, SH)*.08);
  const cx = Math.round(s.at[0]*SW), cy = Math.round(s.at[1]*SH), lin = [0, 0, 0]; let n = 0;
  for(let y = Math.max(0, cy - R); y < Math.min(SH, cy + R); y++) for(let x = Math.max(0, cx - R); x < Math.min(SW, cx + R); x++){
    const k = (y*SW + x)*4, r = px[k], g = px[k+1], b = px[k+2], Y = .2126*r + .7152*g + .0722*b;
    if(skinWeight(skinHue([r, g, b])) <= .3) continue; lin[0] += dec(r); lin[1] += dec(g); lin[2] += dec(b); n++; }
  const [r, g, b] = lin.map(v => v/Math.max(n, 1)), l = Math.cbrt(.4122214708*r + .5363325363*g + .0514459929*b), m = Math.cbrt(.2119034982*r + .6806995451*g + .1073969566*b),
    sc = Math.cbrt(.0883024619*r + .2817188376*g + .6299787005*b), A = 1.9779984951*l - 2.4285922050*m + .4505937099*sc, B = .0259040371*l + .7827717662*m - .8086757660*sc;
  let oh = Math.atan2(B, A)*180/Math.PI; if(oh < 0) oh += 360;
  return {t: +video.currentTime.toFixed(2), skin: true, okHue: +oh.toFixed(1), ycc123Off: +((s.hue - 123 + 540) % 360 - 180).toFixed(1), skinIRE: +s.ire.toFixed(1), n, exp: +S.exp.toFixed(2), rot: +S.skinRot.toFixed(1)};
});
await at(GRADE_T);
// grade at GRADE_T with the chosen input profile, then measure every frame
await page.evaluate(([i, noskin]) => { S.input = i; S.tone = i >= 1 ? 1 : 0; if(noskin){ autoExposure(); autoWB(); balanceToSkin(); } else autoBase(); }, [INPUT, !!process.env.NOSKIN]);
const out = {input: INPUT, grade_t: GRADE_T, frames: []};
for(const t of TIMES){ await at(t); out.frames.push(await measure()); }
console.log(JSON.stringify(out, null, 1));
if(errors.length) console.log('page errors:', errors.slice(0, 5));
await browser.close(); server.close();
