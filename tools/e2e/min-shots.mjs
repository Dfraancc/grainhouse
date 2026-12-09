// Simple-mode minimal UI check (22): counts the visible clickable controls with a video loaded and writes shots/min-<tag>-*.png.
// Usage: node min-shots.mjs <tag>   (tag: before | after)
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'url'; import path from 'path'; import os from 'os'; import http from 'http'; import fs from 'fs';
const tag = process.argv[2] || 'after', root = fileURLToPath(new URL('../../', import.meta.url));
const VIDEO = process.env.GH_VIDEO ?? path.join(os.homedir(), 'Downloads/8 Bit Footage SLOG3 Sony ZV1!.mp4');
const IDX = process.env.GH_INDEX; // serve a frozen index.html (the "before" run uses git show HEAD~:index.html)
const srv = http.createServer((q, r) => { const f = q.url.split('?')[0] === '/' && IDX ? IDX : path.join(root, q.url.split('?')[0] === '/' ? 'index.html' : q.url.split('?')[0]); fs.readFile(f, (e, d) => { r.writeHead(e ? 404 : 200); r.end(d); }); }).listen(0);
const BASE = `http://localhost:${srv.address().port}/`;
const b = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
const p = await ctx.newPage(); await p.goto(BASE); await p.waitForFunction(() => typeof S === 'object' && typeof shade === 'function');
await p.evaluate(() => { localStorage.ghCoach = '1'; });
const count = (all) => p.evaluate((all) => {
  const sel = 'button, select, summary, a[href], input[type=range], input[type=checkbox], label.btn, .tile';
  const seen = [];
  for (const e of document.querySelectorAll(sel)) {
    const cs = getComputedStyle(e), r = e.getBoundingClientRect();
    if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 1 || r.height < 1 || (!all && (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth))) continue;
    if (e.closest('[hidden], #coach:not([open]), #menu:not(.open), #keys[hidden]')) continue;
    if (e.closest('details:not([open])') && e.tagName !== 'SUMMARY') continue;
    if (e.type === 'checkbox' && e.closest('.sw') && r.width < 8) { /* switch: counted through its own box */ }
    seen.push((e.id || e.className || e.tagName).toString().slice(0, 24) + ':' + (e.textContent || e.title || '').trim().slice(0, 18));
  }
  return seen;
}, all);
await p.setInputFiles('#file', VIDEO); await p.waitForFunction(() => video && video.currentTime > .3, null, { timeout: 15000 }).catch(() => {});
await p.click('#playBtn').catch(() => {}); await p.waitForTimeout(600);
const c = await count(false), t = await count(true), nt = a => a.filter(x => !x.startsWith('tile:')).length;
console.log(tag, `visible without scrolling: ${c.length} (${nt(c)} without the ${c.length - nt(c)} look tiles); in the whole panel incl. scroll/open sections: ${t.length} (${nt(t)} without tiles)`); if (process.env.LIST) console.log(c.join('\n'));
await p.screenshot({ path: root + `shots/min-${tag}-1-video.png` });
await p.click('#autoBtn'); await p.waitForTimeout(1500);
await p.screenshot({ path: root + `shots/min-${tag}-2-graded.png` });
await b.close(); srv.close();
