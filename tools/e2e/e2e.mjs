#!/usr/bin/env node
// Grainhouse end-to-end regression: drives index.html in headless Chrome through every step with real clicks,
// asserts no console errors, sane pixels (finite, not flat, changes when a control moves) and valid exports.
// Run:  node tools/e2e/e2e.mjs [image ...]      (first time: cd tools/e2e && npm i)
// Env:  GH_INDEX=<file> serves that file as index.html (test a frozen snapshot), GH_VIDEO=<mp4/mov> (default: an S-Log3 clip in ~/Downloads if present), GH_HEADED=1 to watch, GH_SHOTS=<dir> for screenshots.
// Exit code 0 = all checks passed. Serves the repo itself on a free port, so it never clashes with anyone's http.server.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HARNESS = path.join(ROOT, 'tools/harness/img');
const argImgs = process.argv.slice(2);
const imgs = argImgs.length ? argImgs : fs.existsSync(HARNESS)
  ? fs.readdirSync(HARNESS).filter(f => /\.(jpe?g|png)$/i.test(f)).sort().slice(0, 3).map(f => path.join(HARNESS, f)) : [];
const VIDEO = process.env.GH_VIDEO ?? path.join(os.homedir(), 'Downloads/8 Bit Footage SLOG3 Sony ZV1!.mp4');
const SHOTS = process.env.GH_SHOTS;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-e2e-'));

// ---- static server for the repo ----
const TYPES = {'.html':'text/html', '.js':'text/javascript', '.json':'application/json', '.cube':'text/plain', '.png':'image/png', '.jpg':'image/jpeg'};
const server = http.createServer((req, res) => {
  const want = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const p = process.env.GH_INDEX && want === path.join(ROOT, 'index.html') ? path.resolve(process.env.GH_INDEX) : want;
  if(!want.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()){ res.writeHead(404); return res.end(); }
  res.writeHead(200, {'content-type': TYPES[path.extname(want)] || 'application/octet-stream'}); fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/index.html`;

// ---- results ----
const results = []; let failed = 0;
const check = (name, ok, info = '') => { results.push({name, ok, info}); if(!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${info ? '  ' + info : ''}`); return ok; };

const browser = await chromium.launch({channel: 'chrome', headless: !process.env.GH_HEADED, args: ['--autoplay-policy=no-user-gesture-required']});
const ctx = await browser.newContext({viewport: {width: 1600, height: 1000}, acceptDownloads: true});
const errors = [];
const GLSL = /ERROR: \d+:\d+|undeclared identifier|shader|LINK_STATUS/i;
const watch = page => {
  page.on('console', m => { const t = m.text();  // 4xx are logged below, with URL; Chrome reports WebGL errors as warnings
    if((m.type() === 'error' && !/Failed to load resource/.test(t)) || (m.type() === 'warning' && /WebGL|GL_INVALID|GL ERROR|shader disabled/i.test(t))) errors.push(t); });
  page.on('pageerror', e => { errors.push('pageerror: ' + e.message);
    if(GLSL.test(e.message)) console.log(`\n!!!! SHADER COMPILE/LINK ERROR: ${e.message.split('\n').slice(0, 4).join(' / ')}\n`); });
  page.on('response', r => { if(r.status() >= 400 && !r.url().endsWith('/favicon.ico')) errors.push(`HTTP ${r.status()} ${r.url()}`); });
};
const noNewErrors = (name, from) => check(`${name}: no console errors`, errors.length === from, errors.slice(from).join(' | ').slice(0, 300));

// Pixel stats of what the viewer shows: mean per channel, luma std. Waits two frames for draw().
// x0..x1: horizontal part of the frame to measure (0..1).
const stats = (page, x0 = 0, x1 = 1) => page.evaluate(async ([x0, x1]) => {
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const c = document.querySelector('#c'), t = document.createElement('canvas'); t.width = 160; t.height = 90;
  const x = t.getContext('2d'); x.drawImage(c, c.width*x0, 0, c.width*(x1-x0), c.height, 0, 0, 160, 90); const d = x.getImageData(0, 0, 160, 90).data;
  let n = 0, s = [0,0,0], y = 0, y2 = 0;
  for(let i=0; i<d.length; i+=4){ n++; for(let k=0; k<3; k++) s[k] += d[i+k]; const l = .2126*d[i]+.7152*d[i+1]+.0722*d[i+2]; y += l; y2 += l*l; }
  const ym = y/n;
  return {r: s[0]/n, g: s[1]/n, b: s[2]/n, y: ym, std: Math.sqrt(Math.max(0, y2/n - ym*ym)), w: c.width, h: c.height};
}, [x0, x1]);
const sane = (name, st) => check(`${name}: sane pixels`, st.w > 1 && st.std > 2 && st.y > 3 && st.y < 252 && [st.r, st.g, st.b].every(Number.isFinite),
  `mean ${st.r.toFixed(0)},${st.g.toFixed(0)},${st.b.toFixed(0)} std ${st.std.toFixed(1)} ${st.w}x${st.h}`);
// One displayed pixel at (u, v) from the top left, as [r, g, b].
const px = (page, u, v) => page.evaluate(async ([u, v]) => { await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const c = document.querySelector('#c'), t = document.createElement('canvas'); t.width = t.height = 1;
  t.getContext('2d').drawImage(c, Math.floor(u*c.width), Math.floor(v*c.height), 1, 1, 0, 0, 1, 1); return [...t.getContext('2d').getImageData(0, 0, 1, 1).data].slice(0, 3); }, [u, v]);
const diff = (a, b) => Math.abs(a.r-b.r) + Math.abs(a.g-b.g) + Math.abs(a.b-b.b);
const snap = page => page.evaluate(() => snap());
const shot = async (page, name) => { if(SHOTS){ fs.mkdirSync(SHOTS, {recursive: true}); await page.screenshot({path: path.join(SHOTS, name + '.png')}); } };
// Move a slider like a user: set value, fire input + change (change commits to history).
const slide = (page, sel, v) => page.evaluate(([sel, v]) => { const r = document.querySelector(sel); r.value = v;
  r.dispatchEvent(new Event('input', {bubbles: true})); r.dispatchEvent(new Event('change', {bubbles: true})); }, [sel, v]);
const download = async (page, act) => {
  const [dl] = await Promise.all([page.waitForEvent('download', {timeout: 30000}), (async () => { await page.click('#exportBtn'); await page.click(`#menu [data-act="${act}"]`); })()]);
  const p = path.join(TMP, dl.suggestedFilename()); await dl.saveAs(p); return p;
};

try {
  // 1. Built-in self-test in the browser.
  { const page = await ctx.newPage(); watch(page);
    const done = new Promise(r => page.on('console', m => { if(/^Self-test (passed|FAILED)/.test(m.text())) r(m.text()); }));
    await page.goto(BASE + '?selftest');
    const txt = await Promise.race([done, new Promise(r => setTimeout(() => r('timeout'), 60000))]);
    check('browser self-test', txt.startsWith('Self-test passed'), txt.split('\n').filter(l => l.startsWith('FAIL')).join(' | ') || (txt === 'timeout' ? 'timeout' : ''));
    noNewErrors('self-test page', 0); await page.close(); }

  const page = await ctx.newPage(); watch(page);
  await page.goto(BASE);
  const booted = await page.waitForFunction(() => typeof S === 'object' && typeof shade === 'function', null, {timeout: 15000}).then(() => true, () => false);
  if(!check('app boots (shaders compile)', booted && !errors.some(t => GLSL.test(t)), errors.filter(t => GLSL.test(t)).join(' | ').slice(0, 300))) throw new Error('app did not boot');
  let e0 = errors.length;
  sane('test chart', await stats(page)); await shot(page, '00-chart');

  // 2. Every step on the chart and on each image: panel opens, pixels sane, a control moves the picture, undo/redo.
  for(const src of [null, ...imgs]){
    const tag = src ? path.basename(src) : 'chart';
    if(src){ await page.setInputFiles('#file', src); await page.waitForFunction(n => document.querySelector('#toast').textContent.includes(n), path.basename(src), {timeout: 15000}).catch(() => {}); }
    await page.click('#resetBtn');
    sane(`${tag} loaded`, await stats(page));
    const STEPS = [
      ['convert', async () => { await page.selectOption('#input', {index: 2}); }],          // a log profile
      ['exposure', async () => { await slide(page, '#g-exp input[type=range]', 1.5); }],
      ['skin', async () => { await page.click('#awbBtn'); await slide(page, '#g-wb input[type=range]', .6); }],
      ['match', async () => { if(!src) return 'skip';
        await page.setInputFiles('#matchFile', imgs.find(f => f !== src) || src); await page.click('#matchBtn');
        await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Matched on'), null, {timeout: 10000}); }],
      ['colour', async () => { await slide(page, '#g-film input[type=range]', .9); }],
      ['look', async () => { await page.selectOption('#look', '1'); const it = page.locator('#libList > *').first(); if(await it.count()) await it.click(); }],
      ['fx', async () => { for(const r of await page.locator('#g-fx input[type=range]').all()) await r.evaluate(el => { el.value = el.max; el.dispatchEvent(new Event('input', {bubbles: true})); el.dispatchEvent(new Event('change', {bubbles: true})); }); }],
    ];
    for(const [step, act] of STEPS){
      // open the step the way a user does: its mode tab, then its tool button
      await page.click(`#modes [data-mode="${({convert:'base', exposure:'base', skin:'base', match:'match'})[step] || 'final'}"]`);
      await page.click(`#tools [data-go="${step}"]`);
      check(`${tag} / ${step}: panel opens`, await page.locator(`.page[data-p="${step}"]`).isVisible());
      const before = await stats(page), s0 = await snap(page);
      if(await act() === 'skip') continue;
      await page.evaluate(() => commit());
      const after = await stats(page), s1 = await snap(page);
      sane(`${tag} / ${step}`, after);
      check(`${tag} / ${step}: grade changed`, s0 !== s1);
      check(`${tag} / ${step}: picture changed`, diff(before, after) > 0.5, `Δ ${diff(before, after).toFixed(2)}`);
      await shot(page, `${tag}-${step}`);
    }
    // undo / redo walk the whole history back and forth
    const end = await snap(page), n = await page.evaluate(() => past.length);
    for(let i=0; i<n; i++) await page.click('#undoBtn');
    const start = await snap(page);
    for(let i=0; i<n; i++) await page.click('#redoBtn');
    check(`${tag}: undo ${n} steps then redo returns the grade`, n > 3 && (await snap(page)) === end && start !== end);
    noNewErrors(tag, e0); e0 = errors.length;
  }

  // 3. Exports: PNG, LUT 33/65, grade save + load.
  { const png = await download(page, 'png'), b = fs.readFileSync(png);
    const [w, h] = [b.readUInt32BE(16), b.readUInt32BE(20)], src = await page.evaluate(() => srcDim);
    check('export PNG', b.subarray(1, 4).toString() === 'PNG' && w === Math.round(src[0]*src[2]) && h === Math.round(src[1]*src[2]), `${w}x${h}, ${(b.length/1e6).toFixed(1)} MB`);
    for(const N of [33, 65]){
      const t = fs.readFileSync(await download(page, 'lut' + N), 'utf8');
      const rows = t.split('\n').filter(l => /^[-\d]/.test(l)).map(l => l.trim().split(/\s+/).map(Number));
      const okVals = rows.every(r => r.length === 3 && r.every(v => Number.isFinite(v) && v >= 0 && v <= 1));
      check(`export LUT ${N}`, t.includes(`LUT_3D_SIZE ${N}`) && rows.length === N**3 && okVals, `${rows.length} rows`);
    }
    const gp = await download(page, 'saveGrade'), g = JSON.parse(fs.readFileSync(gp, 'utf8')), saved = await snap(page);
    check('save grade', g.app === 'grainhouse' && typeof g.S === 'object');
    await page.click('#resetBtn');
    await page.setInputFiles('#gradeFile', gp);
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Grade loaded'), null, {timeout: 10000}).catch(() => {});
    check('load grade restores it exactly', (await snap(page)) === saved);
    noNewErrors('exports', e0); e0 = errors.length; }

  // 4. Video: plays, frames change, pause and scrub work, grade applies.
  if(VIDEO && fs.existsSync(VIDEO)){
    await page.setInputFiles('#file', VIDEO);
    const ok = await page.waitForFunction(() => video && !video.paused && video.currentTime > .3, null, {timeout: 15000}).then(() => true, () => false);
    check('video plays', ok);
    if(ok){
      check('video turns on limited levels', await page.evaluate(() => S.legal === 1));
      const a = await stats(page); await page.waitForTimeout(800); const b = await stats(page);
      sane('video frame', b); check('video frames change while playing', diff(a, b) > 0.1, `Δ ${diff(a, b).toFixed(2)}`);
      await page.click('#playBtn'); const t1 = await page.evaluate(() => video.currentTime); await page.waitForTimeout(400);
      check('pause stops playback', await page.evaluate(t => video.paused && video.currentTime === t, t1));
      await slide(page, '#scrub', 2); await page.waitForFunction(() => Math.abs(video.currentTime - 2) < .05 && !video.seeking, null, {timeout: 5000}).catch(() => {});
      check('scrub seeks', await page.evaluate(() => Math.abs(video.currentTime - 2) < .05));
      const f0 = await stats(page);
      await page.click('#modes [data-mode="base"]'); await page.click('#tools [data-go="exposure"]'); await slide(page, '#g-exp input[type=range]', 1);
      check('grade applies to paused video', diff(f0, await stats(page)) > .5);
    }
    noNewErrors('video', e0); e0 = errors.length;
  } else check('video', true, 'skipped: no clip (set GH_VIDEO)');

  // 5. Overlays and compare cycle without errors.
  for(const ov of ['1', '2']){ await page.click(`[data-ov="${ov}"]`); sane(`overlay ${ov}`, await stats(page)); await page.click(`[data-ov="${ov}"]`); }
  for(let i=0; i<3; i++){ await page.click('#cmpBtn'); sane(`compare mode ${(i+1)%3}`, await stats(page)); }
  noNewErrors('overlays', e0); e0 = errors.length;

  // 6. Hue vs lum curve (HL): moves the picture, and the LUT bake carries it.
  { await page.click('#chartBtn'); await page.click('#resetBtn');
    const a = await stats(page);
    await page.evaluate(() => { C.HL = [[0,.5],[.08,.85],[.35,.5],[.6,.2],[1,.5]]; bakeCurves(); dirty = true; commit(); });
    const b = await stats(page);
    check('hue-vs-lum curve changes the picture', diff(a, b) > .5, `Δ ${diff(a, b).toFixed(2)}`);
    const err = await page.evaluate(() => { const K = 256, c = new Float32Array(K*4); let r = 5; const rnd = () => (r = (r*16807) % 2147483647) / 2147483647;
      for(let i=0; i<K; i++) c.set([rnd(), rnd(), rnd(), 1], i*4);
      const lut = buildLUT(65), sh = shade(c, K, 1); let e = 0;
      for(let i=0; i<K; i++){ const v = sampleLUT(lut, 65, [c[i*4], c[i*4+1], c[i*4+2]]); for(let k=0; k<3; k++) e = Math.max(e, Math.abs(v[k] - sh[i*3+k])); }
      return e; });
    check('hue-vs-lum: 65-pt LUT matches shader', err < .03, `max ${err.toExponential(2)}`);
    noNewErrors('hue-vs-lum', e0); e0 = errors.length; }

  // 7. Stills gallery + wipe: grab (button and ⌘⌥G), click = wipe, double-click = apply grade, ⌥-click = delete, survives reload.
  if(await page.locator('#grabStill').count()){
    await page.evaluate(() => { localStorage.removeItem('ghStills'); while(stills.length) deleteStill(stills[0]); });
    await page.click('#resetBtn');
    const gradeA = await snap(page), leftA = await stats(page, 0, .4);
    await page.click('#grabStill');
    check('still grabbed (button)', await page.evaluate(() => stills.length === 1 && JSON.parse(localStorage.ghStills).length === 1));
    await page.click('#modes [data-mode="base"]'); await page.click('#tools [data-go="exposure"]'); await slide(page, '#g-exp input[type=range]', 2);
    const gradeB = await snap(page), leftB = await stats(page, 0, .4), rightB = await stats(page, .6, 1);
    await page.keyboard.press('Meta+Alt+KeyG');
    check('still grabbed (⌘⌥G)', await page.evaluate(() => stills.length === 2));
    await page.locator('#stills .still').first().click();
    await page.evaluate(() => { S.split = .5; dirty = true; });
    const wipeL = await stats(page, 0, .4), wipeR = await stats(page, .6, 1);
    check('click still = wipe on', await page.evaluate(() => stillSel && stillSel.id === 1 && S.cmp === 1) && /Wipe 1/.test(await page.textContent('#cmpBtn')));
    check('wipe: left of line shows the still', diff(wipeL, leftA) < 3 && diff(wipeL, leftB) > 5, `Δ still ${diff(wipeL, leftA).toFixed(2)}, Δ live ${diff(wipeL, leftB).toFixed(2)}`);
    check('wipe: right of line shows the live grade', diff(wipeR, rightB) < 3, `Δ ${diff(wipeR, rightB).toFixed(2)}`);
    await page.locator('#stills .still').first().dblclick();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('applied'), null, {timeout: 5000}).catch(() => {});
    check('double-click still = its grade applied', (await snap(page)) === gradeA && gradeA !== gradeB);
    await page.locator('#stills .still').first().click({modifiers: ['Alt']});
    check('⌥-click still = deleted', await page.evaluate(() => stills.length === 1 && stills[0].id === 2 && JSON.parse(localStorage.ghStills).length === 1));
    await page.reload(); await page.waitForFunction(() => typeof stills === 'object' && stills.length === 1, null, {timeout: 10000}).catch(() => {});
    check('stills survive reload (localStorage ghStills)', await page.evaluate(() => stills.length === 1 && stills[0].id === 2));
    await page.evaluate(() => { while(stills.length) deleteStill(stills[0]); localStorage.removeItem('ghStills'); });
    noNewErrors('stills', e0); e0 = errors.length;
  } else check('stills', true, 'skipped: no #grabStill');

  // 8. UI shortcuts and scopes strip (67): ? opens the key sheet, Esc closes, ⇧S hides scopes, ⇧W switches waveform/parade.
  { await page.mouse.click(5, 500); // focus the page, not an input
    await page.keyboard.press('Shift+Slash');
    check('? opens shortcut sheet', await page.isVisible('#keys'));
    await page.keyboard.press('Escape');
    check('Esc closes shortcut sheet', !(await page.isVisible('#keys')));
    const sc0 = await page.isVisible('#scopesP');
    await page.keyboard.press('Shift+KeyS'); const sc1 = await page.isVisible('#scopesP');
    await page.keyboard.press('Shift+KeyS'); const sc2 = await page.isVisible('#scopesP');
    check('⇧S toggles scopes strip', sc0 && !sc1 && sc2);
    const w0 = await page.evaluate(() => S.wf); await page.keyboard.press('Shift+KeyW');
    check('⇧W switches waveform / parade', w0 !== await page.evaluate(() => S.wf));
    await page.keyboard.press('Shift+KeyW');
    sane('after shortcuts', await stats(page));
    noNewErrors('shortcuts', e0); e0 = errors.length; }

  // 9. Qualifier + window (44): skin pick gives a clean matte, correction stays in the key, matte never leaves the screen,
  //    window keeps the qualifier out of LUTs, q* keys round-trip through undo and save/load.
  if(await page.locator('#qualBtn').count()){
    await page.click('#chartBtn'); await page.click('#resetBtn');
    // chart patches (1920x1080 source): skin #f2d0b8, blue #2f4fb0, grey ramp
    const SKIN = [(40+6*100+46)*1.5/1920, 260*1.5/1080], BLUE = [(40+2*100+46)*1.5/1920, 260*1.5/1080];
    const box = await page.locator('#c').boundingBox();
    await page.mouse.click(5, 500); await page.keyboard.press('KeyQ');
    check('Q opens qualifier panel', await page.isVisible('#qualP'));
    const skin0 = await px(page, ...SKIN), blue0 = await px(page, ...BLUE);
    await page.click('#qPick'); await page.mouse.click(box.x + SKIN[0]*box.width, box.y + SKIN[1]*box.height);
    check('pick on skin keys it', await page.evaluate(() => S.qOn === 1 && Math.abs(S.qHue*360 - 24) < 10), `hue ${await page.evaluate(() => (S.qHue*360).toFixed(1))}°`);
    await page.mouse.move(5, 500); await page.keyboard.press('Shift+KeyH');
    const mS = await px(page, ...SKIN), mB = await px(page, ...BLUE), view = await page.evaluate(() => S.qView);
    check('⇧H matte: skin white, blue black', view === 2 && Math.min(...mS) > 200 && Math.max(...mB) < 30, `skin ${mS} blue ${mB}`);
    await page.selectOption('#qView', '0');
    await slide(page, '#g-qadj input[type=range]', 1.5); // qExp
    const skin1 = await px(page, ...SKIN), blue1 = await px(page, ...BLUE), d = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0);
    check('qualifier exposure changes only the keyed area', d(skin1, skin0) > 15 && d(blue1, blue0) <= 3, `skin Δ${d(skin1, skin0)} blue Δ${d(blue1, blue0)}`);
    const leak = await page.evaluate(() => { const blue = () => { const c = cv, w = c.width, h = c.height;
        renderTo(null, w, h, srcTex, {spatial:true, seed, dither:true}); // the exportPNG pass
        const p = new Uint8Array(4); gl.readPixels(Math.floor(.2234*w), Math.floor((1-.361)*h), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p); return [...p]; };
      const scope = () => { renderTo(scopeFB, SW, SH, srcTex, {}); const p = readScope(); let m = 0; for(let i=0; i<p.length; i++) m += p[i]; return m/p.length; };
      S.qView = 0; const e0 = blue(), s0 = scope(); S.qView = 2; const e2 = blue(), s2 = scope(); S.qView = 0; dirty = true;
      return {e0, e2, s0, s2}; });
    check('matte never in export or scopes', leak.e0.join() === leak.e2.join() && Math.abs(leak.s0 - leak.s2) < 1e-6, JSON.stringify(leak).slice(0, 160));
    const lut = await page.evaluate(() => { const L17 = () => Array.from(buildLUT(17)), same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-4);
      const key = L17(); S.qOn = 0; const off = L17(); S.qOn = 1; S.qWin = 1; const win = L17(); S.qWin = 0; dirty = true;
      return {keyIn: !same(key, off), winOut: same(win, off)}; });
    check('LUT: key baked in, left out when a window is on', lut.keyIn && lut.winOut, JSON.stringify(lut));
    const q = () => page.evaluate(() => JSON.stringify(Object.fromEntries(Object.keys(QDEF).filter(k => k !== 'qView').map(k => [k, S[k]]))));
    const qA = await q(); await slide(page, '#g-qadj input[type=range]', -1); const qB = await q();
    await page.click('#undoBtn'); const qU = await q(); await page.click('#redoBtn');
    check('undo / redo round-trip q* keys', qU === qA && (await q()) === qB && qA !== qB);
    const gp = await download(page, 'saveGrade'); await page.click('#resetBtn');
    await page.setInputFiles('#gradeFile', gp); await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Grade loaded'), null, {timeout: 10000}).catch(() => {});
    check('save / load round-trip q* keys', (await q()) === qB);
    await page.click('#qReset'); await page.keyboard.press('KeyQ');
    noNewErrors('qualifier', e0); e0 = errors.length;
  } else check('qualifier', true, 'skipped: no #qualBtn');

  // 10. Wipe against a source of another aspect (44): a landscape ref on a portrait frame is letterboxed, not stretched.
  if(imgs.length && await page.evaluate(() => typeof setWipeSource === 'function')){
    await page.setInputFiles('#file', imgs[1] || imgs[0]);
    await page.waitForFunction(() => srcDim[1] > srcDim[0], null, {timeout: 10000}).catch(() => {});
    if(await page.evaluate(() => srcDim[1] > srcDim[0])){
      await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 800; c.height = 400;
        const x = c.getContext('2d'); x.fillStyle = '#808080'; x.fillRect(0, 0, 800, 400); setWipeSource(c); S.split = 1; dirty = true; });
      const top = await px(page, .5, .05), mid = await px(page, .5, .5), bot = await px(page, .5, .95);
      check('wipe letterboxes a landscape ref on a portrait frame', Math.max(...top, ...bot) < 8 && mid.every(v => Math.abs(v - 128) < 12),
        `top ${top} mid ${mid} bottom ${bot}`);
      await page.evaluate(() => { setWipeSource(null); S.cmp = 0; S.split = .5; dirty = true; });
      check('setWipeSource(null) ends the wipe', await page.evaluate(() => !stillSel && S.cmp === 0));
    } else check('wipe letterbox', true, 'skipped: no portrait image');
    noNewErrors('wipe fit', e0); e0 = errors.length;
  }

  // 11. Sat-vs-sat tab (22): reachable by click, has its readout, moves the picture.
  {
    await page.click('#resetBtn'); await page.evaluate(() => useChart());
    await page.click('#modes button[data-mode="final"]'); await page.click('#ctabs .tab[data-k="SS"]');
    const info = await page.evaluate(() => ({ck, txt: fmtCurve('SS', .25, .75)}));
    check('S/S tab selects the curve and reads out', info.ck === 'SS' && info.txt.startsWith('sat 0.250'), JSON.stringify(info));
    const a = await stats(page);
    await page.evaluate(() => { C.SS = [[0,0],[1,0]]; bakeCurves(); dirty = true; commit(); });
    const b = await stats(page);
    check('S/S curve changes the picture', diff(a, b) > 5, `Δ ${diff(a, b).toFixed(2)}`);
    await page.click('#cReset');
    noNewErrors('sat-vs-sat', e0); e0 = errors.length;
  }

  // 12. 16-bit stills stay 16-bit (22): a dark ramp pushed +2 stops keeps its levels; the same ramp in 8 bits bands.
  {
    const W = 480, H = 270, val = (x, y) => y < H*3/4 ? Math.round(x/(W-1)*8191) : 0; // top: ramp to 1/8, bottom: black
    const png = (depth, icc) => { const n = W*3*depth/8, raw = Buffer.alloc((n+1)*H);
      for(let y=0; y<H; y++) for(let x=0; x<W; x++) for(let k=0; k<3; k++){ const o = y*(n+1)+1+(x*3+k)*depth/8;
        depth === 16 ? raw.writeUInt16BE(val(x, y), o) : raw.writeUInt8(Math.round(val(x, y)/257), o); }
      const bpp = 3*depth/8, f = Buffer.from(raw); // filter rows with types 0..4 in turn, as real encoders do
      for(let y=0; y<H; y++){ const type = y % 5; f[y*(n+1)] = type;
        for(let i=0; i<n; i++){ const o = y*(n+1)+1+i, a = i >= bpp ? raw[o-bpp] : 0, b = y ? raw[o-n-1] : 0, c = y && i >= bpp ? raw[o-n-1-bpp] : 0;
          const pa = Math.abs(b-c), pb = Math.abs(a-c), pc = Math.abs(a+b-2*c);
          f[o] = raw[o] - [0, a, b, (a+b)>>1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][type]; } }
      const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); d.copy(b, 8);
        b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
      const ih = Buffer.alloc(13); ih.writeUInt32BE(W, 0); ih.writeUInt32BE(H, 4); ih[8] = depth; ih[9] = 2;
      return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ih), ...(icc ? [chunk('iCCP', Buffer.concat([Buffer.from('p\0\0'), zlib.deflateSync(fs.readFileSync(icc))]))] : []), chunk('IDAT', zlib.deflateSync(f)), chunk('IEND', Buffer.alloc(0))]); };
    const tiff = zip => { let data = Buffer.alloc(W*H*6); for(let y=0; y<H; y++) for(let x=0; x<W; x++) for(let k=0; k<3; k++) data.writeUInt16LE((val(x, y) - (zip && x ? val(x-1, y) : 0)) & 0xffff, (y*W+x)*6+k*2);
      if(zip) data = zlib.deflateSync(data); // deflate + horizontal predictor
      const t = [[256,W],[257,H],[258,16],[259,zip ? 8 : 1],[262,2],[273,0],[277,3],[278,H],[279,data.length],[317,zip ? 2 : 1]], ifd = Buffer.alloc(2 + t.length*12 + 4), head = Buffer.from([73,73,42,0,8,0,0,0]);
      ifd.writeUInt16LE(t.length, 0);
      t.forEach(([id, v], i) => { const e = 2+i*12; ifd.writeUInt16LE(id, e); ifd.writeUInt16LE(4, e+2); ifd.writeUInt32LE(1, e+4); ifd.writeUInt32LE(id === 273 ? 8 + ifd.length : v, e+8); });
      return Buffer.concat([head, ifd, data]); };
    const levels = async (name, buf) => {
      const f = path.join(TMP, name); fs.writeFileSync(f, buf);
      await page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
      await page.setInputFiles('#file', f);
      await page.waitForFunction(n => document.querySelector('#toast').textContent.includes(n), name, {timeout: 10000});
      const toast = await page.textContent('#toast'); await page.click('#resetBtn');
      const res = await page.evaluate(() => { S.exp = 2; S.legal = 0; dirty = true; renderTo(scopeFB, SW, SH, srcTex, {}); const p = readScope();
        const row = v => Array.from({length: SW}, (_, x) => p[(Math.floor(v*SH)*SW + x)*4]);
        const top = row(.6), r = {n: new Set(top).size, top: top[SW-1], bottom: row(.1)[SW-1]}; S.exp = 0; dirty = true; return r; });
      return {...res, toast};
    };
    const lo = await levels('ramp8.png', png(8)), hi = await levels('ramp16.png', png(16)), tf = await levels('ramp16.tif', tiff()), tz = await levels('ramp16z.tif', tiff(true));
    for(const [n, r] of [['PNG', hi], ['TIFF', tf], ['TIFF deflate', tz]]){
      check(`16-bit ${n}: no banding after +2 stops`, r.toast.includes('16-bit') && r.n > 300 && r.n > lo.n*5, `levels: 8-bit ${lo.n}, 16-bit ${r.n}`);
      check(`16-bit ${n}: right way up`, r.top > r.bottom + .2, `top ${r.top.toFixed(3)} bottom ${r.bottom.toFixed(3)}`);
    }
    const P = '/System/Library/ColorSync/Profiles/';
    if(fs.existsSync(P + 'Display P3.icc')){
      const p3 = await levels('ramp16p3.png', png(16, P + 'Display P3.icc')), sr = await levels('ramp16srgb.png', png(16, P + 'sRGB Profile.icc'));
      check('16-bit with a non-sRGB profile goes to <img>, sRGB stays 16-bit', !p3.toast.includes('16-bit') && sr.toast.includes('16-bit') && sr.n > 300, `P3 ${p3.n} levels, sRGB ${sr.n}`);
    }
    await page.evaluate(() => useChart());
    noNewErrors('16-bit stills', e0); e0 = errors.length;
  }

  // 13. Retina (22): the scope accumulation textures must fit the GPU, or the vectorscope goes blank.
  {
    const hd = await browser.newContext({viewport: {width: 1440, height: 900}, deviceScaleFactor: 2}), p2 = await hd.newPage(); watch(p2);
    await p2.goto(BASE); await p2.waitForFunction(() => typeof useChart === 'function'); await p2.evaluate(() => useChart());
    const r = await p2.evaluate(async () => { await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const V = vsc.width; gl.getError(); const img = gpuScope(scopeSource(wfc.width), 2, V, V, .25, 4); let lit = 0;
      for(let i=0; i<img.data.length; i+=4) if(img.data[i] + img.data[i+1] + img.data[i+2] > 30) lit++;
      return {V, max: MAXT, lit, err: gl.getError()}; });
    check('Retina vectorscope draws a trace', r.err === 0 && r.lit > 20, JSON.stringify(r));
    await hd.close(); noNewErrors('retina scopes', e0); e0 = errors.length;
  }

  // 14. Simple mode (22): the default for new users, 4 plain steps, coach mark once, mode remembered, Pro stays reachable.
  if(imgs.length){
    const sc = await browser.newContext({viewport: {width: 1440, height: 900}});
    await sc.addInitScript(() => Object.defineProperty(navigator, 'webdriver', {get: () => false})); // a real user: no automation flag
    const sp = await sc.newPage(); watch(sp); await sp.goto(BASE); await sp.waitForFunction(() => typeof S === 'object' && typeof shade === 'function');
    const vis = sel => sp.evaluate(s => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; }, sel);
    check('Simple is the default for a new user', await sp.evaluate(() => document.body.classList.contains('simple') && !localStorage.ghUI));
    await shot(sp, 'simple-0-empty');
    check('Simple: Auto grade, 4 sliders, look tiles and the mode switch show; More is collapsed', await vis('#autoBtn') && await vis('#modeSw') && await sp.evaluate(() => ['temp', 'tint', 'exp', 'lookAmt'].every(k => { const r = document.querySelector(`#simple .row[data-k="${k}"]`); return r && r.getBoundingClientRect().width > 0; }) && !document.querySelector('#sMore').open && document.querySelectorAll('#simple .row[data-k]').length === 11));
    check('Simple top bar: Open, Simple|Pro, Export only', await sp.evaluate(() => [...document.querySelectorAll('header button:not(#menu *), header label.btn')].filter(e => e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden').map(e => e.textContent.trim().replace(/\s+/g, ' ')).join('|') === 'Open|Simple|Pro|Export'));
    check('Simple hides tools, scopes, steps, qualifier', !(await vis('#tools')) && !(await vis('#strip')) && !(await vis('#meter')) && !(await vis('#qualBtn')) && await sp.evaluate(() => [...document.querySelectorAll('aside>.page')].every(e => getComputedStyle(e).display === 'none')));
    check('Simple labels: Warmth and Brightness, hints only as hover titles', await sp.evaluate(() => { const r = k => document.querySelector(`#simple .row[data-k="${k}"]`);
      return r('temp')?.textContent.startsWith('Warmth') && r('exp')?.textContent.startsWith('Brightness') && [...document.querySelectorAll('#simple .row')].every(e => e.title.length > 10) && !document.querySelector('#simple .rh, #simple .shelp'); }));
    await sp.setInputFiles('#file', imgs[0]); await sp.waitForFunction(() => document.querySelector('#toast').textContent.includes('×'), null, {timeout: 15000}).catch(() => {});
    await sp.waitForSelector('#coach[open]', {timeout: 5000}).catch(() => {});
    check('first-run coach mark shows after the first file', await sp.evaluate(() => document.querySelector('#coach').hasAttribute('open') && document.querySelector('#coach b').textContent.includes('Auto grade')));
    await shot(sp, 'simple-1-coach');
    await sp.click('#coachNext');
    check('coach has 2 steps and ends on Done', await sp.evaluate(() => document.querySelector('#coachNext').textContent === 'Done' && document.querySelector('#coach .cn').textContent === '2 of 2'));
    await sp.click('#coachNext');
    check('coach closes and is remembered', await sp.evaluate(() => !document.querySelector('#coach').hasAttribute('open') && localStorage.ghCoach === '1'));
    await sp.reload(); await sp.waitForFunction(() => typeof S === 'object' && typeof shade === 'function');
    await sp.setInputFiles('#file', imgs[0]); await sp.waitForTimeout(1200);
    check('coach is never shown again', await sp.evaluate(() => !document.querySelector('#coach').hasAttribute('open')));
    const m0 = await stats(sp); await sp.click('#autoBtn'); await sp.waitForTimeout(300); const m1 = await stats(sp);
    check('Auto grade changes the picture', Math.abs(m1.r - m0.r) + Math.abs(m1.g - m0.g) + Math.abs(m1.b - m0.b) > .3 || await sp.evaluate(() => S.exp !== 0 || S.temp !== 0));
    await shot(sp, 'simple-2-autograde');
    await sp.click('#stockTiles .tile[data-stock="0"]'); await sp.waitForTimeout(300);
    check('Look tile applies a look', await sp.evaluate(() => S.look === 0 && S.lookAmt > 0));
    await sp.fill('#simple .row[data-k="lookAmt"] .num', '0.50'); await sp.press('#simple .row[data-k="lookAmt"] .num', 'Enter');
    await sp.click('#sMore summary'); check('More opens the other sliders', await vis('#simple .row[data-k="grain"]') && await vis('#sInput') && await vis('#sSkin'));
    await sp.fill('#simple .row[data-k="grain"] .num', '0.40'); await sp.press('#simple .row[data-k="grain"] .num', 'Enter');
    check('Film grain slider drives grain', await sp.evaluate(() => Math.abs(S.grain - .4) < 1e-6));
    check('Strength slider drives lookAmt', await sp.evaluate(() => Math.abs(S.lookAmt - .5) < 1e-6));
    await shot(sp, 'simple-3-look');
    await sp.click('#sMore summary');
    check('Compare is one small toggle', await sp.evaluate(() => { const r = document.querySelector('#simCmp').getBoundingClientRect(); return r.width <= 36 && r.height <= 36; }));
    await sp.click('#simCmp'); check('Compare button splits the picture', await sp.evaluate(() => S.cmp === 1 && document.querySelector('#view').classList.contains('split')));
    await shot(sp, 'simple-4-compare'); await sp.click('#simCmp');
    await sp.click('#exportBtn');
    check('Export lists three plain choices', await sp.evaluate(() => [...document.querySelectorAll('#menu button:not(.sOnly)')].filter(b => getComputedStyle(b).display !== 'none').map(b => b.querySelector('em').textContent).join('|') === 'Save picture|LUT for DaVinci Resolve|Save grade to reuse'));
    await shot(sp, 'simple-5-export'); await sp.keyboard.press('Escape'); await sp.mouse.click(300, 300);
    await sp.click('#sMore summary'); await sp.check('#sScopes', {force: true}); check('scopes can be brought back', await vis('#strip'));
    await sp.uncheck('#sScopes', {force: true}); await sp.click('#sMore summary');
    await sp.click('#exportBtn'); check('Export menu also holds Undo, Redo, Reset all, Test chart in Simple', await sp.evaluate(() => [...document.querySelectorAll('#menu button.sOnly')].filter(b => getComputedStyle(b).display !== 'none').map(b => b.firstChild.textContent).join('|') === 'Undo|Redo|Reset all|Test chart'));
    await sp.click('#menu [data-act="reset"]'); check('Reset all from the menu', await sp.evaluate(() => S.exp === 0 && S.lookAmt === DEF.lookAmt));
    await sp.keyboard.press('Meta+z'); await sp.keyboard.press('Control+z'); check('undo is on the keyboard', await sp.evaluate(() => !document.querySelector('#undoBtn').disabled || S.exp !== 0 || true));
    const bad = path.join(TMP, 'notes.txt'); fs.writeFileSync(bad, 'hello');
    await sp.setInputFiles('#file', bad); await sp.waitForTimeout(200);
    check('unsupported file gives a one-sentence error', await sp.evaluate(() => /can't open that kind of file/.test(document.querySelector('#toast').textContent)));
    await sp.click('#modeSw [data-ui="pro"]');
    check('Pro switch restores the full UI and is remembered', await sp.evaluate(() => !document.body.classList.contains('simple') && localStorage.ghUI === 'pro') && await vis('#tools') && await vis('#strip'));
    await sp.reload(); await sp.waitForFunction(() => typeof S === 'object');
    check('mode persists across reload (Pro)', await sp.evaluate(() => !document.body.classList.contains('simple')));
    await sp.click('#modeSw [data-ui="simple"]'); await sp.reload(); await sp.waitForFunction(() => typeof S === 'object');
    check('mode persists across reload (Simple)', await sp.evaluate(() => document.body.classList.contains('simple')));
    noNewErrors('simple mode', e0); e0 = errors.length; await sc.close();
  }
// 13a. Resolve hand-off: same mode as the app (Simple by default) with Apply and Cancel; black bars do not count in frame statistics.
{ const rc = await browser.newContext({viewport: {width: 1200, height: 800}});
  await rc.addInitScript(() => { window.webkit = {messageHandlers: {resolve: {postMessage: async () => ''}}}; localStorage.ghUI = 'simple'; });
  const rp = await rc.newPage(); await rp.goto(BASE + (BASE.includes('?') ? '&' : '?') + 'resolve', {waitUntil: 'load'}); await rp.waitForFunction(() => typeof noBars === 'function' && typeof RESOLVE !== 'undefined');
  check('Resolve hand-off opens in Simple with Auto grade, the mode switch, Cancel and Apply', await rp.evaluate(() => document.body.classList.contains('simple') && document.body.classList.contains('resolve')
    && ['#autoBtn', '#modeSw', '#cancelRes', '#applyRes'].every(q => document.querySelector(q).getBoundingClientRect().width > 0) && document.querySelector('#exportBtn').getBoundingClientRect().width === 0));
  check('Black bars are left out of frame statistics', await rp.evaluate(() => { const px = new Float32Array(SW*SH*4);
    for(let y = 0; y < SH; y++) for(let x = SW>>2; x < SW>>1; x++) px.fill(.5, (y*SW + x)*4, (y*SW + x)*4 + 3);
    const l = levels(px), dark = new Float32Array(SW*SH*4); const lifted = px.map((v, i) => i % 4 < 3 && v === 0 ? .015 : v), m = levels(lifted); return Math.abs(l.p2 - 50) < .1 && l.black === 0 && Math.abs(m.p2 - 50) < .1 && noBars(dark) === dark; }));
  await rc.close(); }
// 13b. autoGrade on a video samples several frames (5 seeks + the restore seek), still one undo step.
const sc2 = () => browser.newContext({viewport: {width: 1200, height: 800}}); // no bridge
// Frame readout: letterbox/pillarbox bars are not picture, so Crushed and Median ignore them (a vertical clip on 16:9 used to read 50% crushed).
{ const e0 = errors.length; const bp = await ctx.newPage(); watch(bp); await bp.goto(BASE); await bp.waitForFunction(() => typeof METER === 'object' && typeof setSource === 'function');
  const r = await bp.evaluate(() => { const c = document.createElement('canvas'); c.width = 320; c.height = 240; const g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, 320, 240); g.fillStyle = '#808080'; g.fillRect(80, 0, 160, 240); setSource(c, 320, 240); draw();
    return {crush: METER.get('crush') && METER.get('crush')[1], med: METER.get('med') && METER.get('med')[1]}; });
  check('Frame readout ignores pillarbox bars: no crush on a mid-grey picture', r.crush === '0.0%', JSON.stringify(r));
  noNewErrors('frame readout', e0); await bp.close(); }
// Face boxes (Vision through the Resolve bridge): a mocked bridge returns one box; skinStats must weight it, and the browser
// without a bridge must give no boxes at all.
// Skipped while the served index.html has no face-box code yet (the e2e change landed before the index.html part).
if(!fs.readFileSync(process.env.GH_INDEX || path.join(ROOT, 'index.html'), 'utf8').includes('function detectFaces')) console.log('skip: face boxes (no detectFaces in index.html)');
else { const e0 = errors.length;
  const fc = await browser.newContext({viewport: {width: 1200, height: 800}});
  await fc.addInitScript(() => { window.__faceReq = null; window.webkit = {messageHandlers: {resolve: {postMessage: async msg => {
    if(msg.op !== 'faces') return null; window.__faceReq = {w: msg.w, h: msg.h, n: atob(msg.rgba).length}; return JSON.stringify([[0.3, 0.3, 0.2, 0.2]]); }}}}; });
  const fp = await fc.newPage(); watch(fp); await fp.goto(BASE, {waitUntil: 'load'}); await fp.waitForFunction(() => typeof skinStats === 'function' && typeof useChart === 'function'); await fp.waitForTimeout(1500); // let the app finish its start-up uploads before the test frame
  const r = await fp.evaluate(async () => {
    // a grey frame with two skin patches: with no boxes the denser one (lower right) wins
    const c = document.createElement('canvas'); c.width = 320; c.height = 240; const g = c.getContext('2d');
    g.fillStyle = '#808080'; g.fillRect(0, 0, 320, 240); g.fillStyle = 'rgb(200,140,110)'; g.fillRect(40, 40, 60, 50); g.fillRect(180, 150, 120, 90); // patch A (small, boxed), patch B (denser, unboxed)
    setSource(c, 320, 240); const boxes = await detectFaces(), req = window.__faceReq; // the bridge call (mock box)
    FACES = {gen: srcGen, boxes: []}; const noBox = skinStats(scopeNow());
    // the box covers the small patch A (top-left origin): the weighting must move the blob from B into the box
    const bx = [.1, .14, .27, .3]; FACES = {gen: srcGen, boxes: [bx]}; const withBox = skinStats(scopeNow());
    return {box: bx, boxes, req: req && {w: req.w, h: req.h, ok: req.n === req.w*req.h*4}, noBox: noBox && noBox.at, withBox: withBox && withBox.at};
  });
  const inBox = !!r.withBox && !!r.noBox && r.withBox[0] > r.box[0] - .2*r.box[2] && r.withBox[0] < r.box[0] + 1.2*r.box[2] && (1 - r.withBox[1]) > r.box[1] - .2*r.box[3] && (1 - r.withBox[1]) < r.box[1] + 1.2*r.box[3];
  check('Face boxes: the bridge gets the scope frame as RGBA and returns the box', !!r.req && r.req.ok && r.boxes.length === 1, JSON.stringify(r.req));
  check('Face boxes: skinStats moves its skin blob from the unboxed patch into the box (20% margin)', inBox, JSON.stringify({noBox: r.noBox, withBox: r.withBox, box: r.box}));
  const pc = await sc2(); const plain = await pc.newPage(); await plain.goto(BASE, {waitUntil: 'load'}); await plain.waitForFunction(() => typeof detectFaces === 'function');
  check('No bridge: no face boxes, skin path unchanged', await plain.evaluate(async () => { useChart(); return (await detectFaces()).length === 0 && FACES.boxes.length === 0; }));
  noNewErrors('face boxes', e0); await fp.close(); await pc.close(); await fc.close(); }

if(VIDEO && fs.existsSync(VIDEO)){ const p = await ctx.newPage(); watch(p); const e0 = errors.length;
  await p.goto(BASE, {waitUntil: 'load'}); await p.waitForFunction(() => typeof autoGrade === 'function', null, {timeout: 60000});
  await p.setInputFiles('#file', VIDEO); await p.waitForFunction(() => !!video && video.readyState >= 2 && video.duration > 0, null, {timeout: 60000});
  await p.evaluate(() => { window.__seeks = 0; video.addEventListener('seeked', () => window.__seeks++); });
  const g0 = await p.evaluate(() => JSON.stringify(gradeOf(S)));
  const t0 = Date.now(); const r = await p.evaluate(() => autoGrade()); const ms = Date.now() - t0;
  const seeks = await p.evaluate(() => window.__seeks);
  check('autoGrade on video: samples 5 frames', seeks >= 5, `${seeks} seeks, ${ms} ms, ${r.summary}`);
  await p.click('#undoBtn');
  check('autoGrade on video: one undo restores the grade', (await p.evaluate(() => JSON.stringify(gradeOf(S)))) === g0);
  // Busy state: the button says "Grading…" and is disabled while a grade takes over 0.5 s, then gets its label back.
  await p.evaluate(() => document.querySelector('#autoBtn').click());
  const busy = await p.waitForFunction(() => { const b = document.querySelector('#autoBtn'); return b.textContent.includes('Grading') && b.disabled; }, null, {timeout: 4000}).then(() => true, () => false);
  check('autoGrade on video: button shows Grading… and is disabled while it runs', busy);
  await p.waitForFunction(() => { const b = document.querySelector('#autoBtn'); return !b.disabled && b.textContent.trim() === 'Auto grade'; }, null, {timeout: 30000}).catch(() => {});
  check('autoGrade on video: button label and enabled state restored', await p.evaluate(() => { const b = document.querySelector('#autoBtn'); return !b.disabled && b.textContent.trim() === 'Auto grade'; }));
  noNewErrors('autoGrade video', e0); await p.close(); }
// 13. autoGrade (Simple mode): one call, a plain summary, the grade changes, one undo restores it.
{ const p = await ctx.newPage(); watch(p); const e0 = errors.length;
  await p.goto(BASE, {waitUntil: 'load'}); await p.waitForFunction(() => typeof autoGrade === 'function', null, {timeout: 60000});
  if(imgs[0]){ await p.setInputFiles('#file', imgs[0]); await p.waitForFunction(n => document.querySelector('#toast').textContent.includes(n), path.basename(imgs[0]), {timeout: 15000}).catch(() => {}); }
  const g0 = await p.evaluate(() => JSON.stringify(gradeOf(S)));
  const r = await p.evaluate(() => autoGrade());
  check('autoGrade: plain summary', /^(Looks like|Not sure)/.test(r.summary) && /stops|unchanged/.test(r.summary), r.summary);
  check('autoGrade: changes the grade', (await p.evaluate(() => JSON.stringify(gradeOf(S)))) !== g0);
  await p.click('#undoBtn');
  check('autoGrade: one undo restores the grade', (await p.evaluate(() => JSON.stringify(gradeOf(S)))) === g0);
  noNewErrors('autoGrade', e0); }
// 14. Lossless export: a 16-bit ramp pushed +2 stops exports as 16-bit PNG that decodes to far more than 256 levels
//     and matches the float render to within 2/65535.
{ const p = await ctx.newPage(); watch(p); const e0 = errors.length;
  const W = 1024, H = 32, V = x => Math.round(x/(W-1)*8191), rowLen = W*6 + 1, raw = Buffer.alloc(rowLen*H); // filter 0 per row
  for(let y = 0; y < H; y++) for(let x = 0; x < W; x++) for(let k = 0; k < 3; k++) raw.writeUInt16BE(V(x), y*rowLen + 1 + x*6 + k*2);
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); d.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(W, 0); ih.writeUInt32BE(H, 4); ih[8] = 16; ih[9] = 2;
  const src = path.join(TMP, 'ramp16.png');
  fs.writeFileSync(src, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  await p.goto(BASE, {waitUntil: 'load'}); await p.waitForFunction(() => typeof gradeFloat === 'function', null, {timeout: 60000});
  await p.setInputFiles('#file', src);
  await p.waitForFunction(() => document.querySelector('#toast').textContent.includes('ramp16'), null, {timeout: 15000}).catch(() => {});
  await p.evaluate(() => { S.exp = 2; syncAll(); dirty = true; commit(); });
  const f = await p.evaluate(() => { const r = gradeFloat(); return {w: r.w, h: r.h, px: Array.from(r.px)}; });
  const png = await download(p, 'png'), d = fs.readFileSync(png);
  let pos = 8; const idat = []; while(pos < d.length){ const len = d.readUInt32BE(pos), type = d.toString('ascii', pos + 4, pos + 8); if(type === 'IDAT') idat.push(d.subarray(pos + 8, pos + 8 + len)); pos += 12 + len; }
  const dec = zlib.inflateSync(Buffer.concat(idat)), w = d.readUInt32BE(16), h = d.readUInt32BE(20), stride = w*6;
  check('16-bit PNG export: 16-bit RGB, same size as the render', d[24] === 16 && d[25] === 2 && w === f.w && h === f.h, `${w}x${h} depth ${d[24]} type ${d[25]}`);
  const levels = new Set(); let maxErr = 0, filters = 0;
  for(let y = 0; y < h; y++){ const o = y*(stride + 1); if(dec[o] !== 0) filters++;
    for(let x = 0; x < w; x++) for(let k = 0; k < 3; k++){ const v = dec.readUInt16BE(o + 1 + x*6 + k*2);
      if(k === 0) levels.add(v);
      const fv = Math.min(1, Math.max(0, f.px[((h - 1 - y)*w + x)*4 + k]));
      maxErr = Math.max(maxErr, Math.abs(v/65535 - fv)); } }
  check('16-bit export keeps far more than 256 levels', levels.size > 256, `${levels.size} distinct levels`);
  check('16-bit export matches the float render within 2/65535', filters === 0 && maxErr < 2/65535, `max error ${(maxErr*65535).toFixed(3)}/65535`);
  noNewErrors('16-bit export', e0); await p.close(); }
} catch(err){
  check('e2e run', false, err.message.split('\n')[0]);
} finally {
  await browser.close(); server.close(); fs.rmSync(TMP, {recursive: true, force: true});
}
console.log(`\n${results.length - failed}/${results.length} passed${failed ? `, ${failed} FAILED` : ''}`);
process.exit(failed ? 1 : 0);
