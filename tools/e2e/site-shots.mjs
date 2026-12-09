// Renders docs/index.html at desktop and mobile widths to shots/site-*.png; checks overflow and console errors.
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'url';
const url = 'file://' + fileURLToPath(new URL('../../docs/index.html', import.meta.url));
const out = fileURLToPath(new URL('../../shots/', import.meta.url));
const b = await chromium.launch({channel: 'chrome'});
let bad = 0;
for (const [name, w, h] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto(url); await p.waitForTimeout(2500);
  const m = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, commits: document.querySelectorAll('#commits .row').length, count: document.querySelector('#sCount').textContent, ci: document.querySelector('#sCi').textContent, iss: document.querySelector('#sIss').textContent, rel: document.querySelector('#rel').textContent }));
  console.log(name, JSON.stringify(m), errs);
  if (m.sw > m.cw) { bad++; console.log('HORIZONTAL OVERFLOW', name); }
  await p.screenshot({ path: out + `site-${name}.png`, fullPage: true });
  await p.screenshot({ path: out + `site-${name}-fold.png` });
  await ctx.close();
}
await b.close(); process.exit(bad);
