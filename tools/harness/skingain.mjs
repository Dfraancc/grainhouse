#!/usr/bin/env node
// Skin rotation response: hue of the skin patch vs skinRot (no other grade), one frame. Usage: node skingain.mjs <frame>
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
  S.skinRot = 0; const hueAt = r => { S.skinRot = r; const s = skinStats(scopeNow()); return s ? s.hue : null; };
  const pts = []; for(const r of [-20,-10,-5,0,5,10,20]) pts.push([r, hueAt(r)]); S.skinRot = 0; return pts; });
console.log(JSON.stringify(r));
await browser.close(); server.close();
