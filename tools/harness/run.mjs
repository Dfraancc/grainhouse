#!/usr/bin/env node
// Runs the skin/exposure harness (harness.js) through the real engine in headless Chrome and prints the score.
// Run:  node tools/harness/run.mjs [algos=none,awb,auto] [variants=all] [--json=<file>]
// Serves the repo on a free port (no clash with other http.server instances). Needs tools/e2e/node_modules (npm i there).
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'tools/e2e/package.json'));
const { chromium } = require('playwright-core');

const args = process.argv.slice(2);
const jsonArg = args.find(a => a.startsWith('--json='));
const evalArg = args.find(a => a.startsWith('--eval='));
const [algoArg = 'none,awb,auto', varArg = ''] = args.filter(a => !a.startsWith('--'));
const probe = evalArg ? fs.readFileSync(evalArg.slice(7), 'utf8') : null; // ad-hoc JS run in the page, after harness.js is loaded
const algos = algoArg.split(',');
const variants = varArg ? varArg.split(',') : null;

const TYPES = {'.html':'text/html', '.js':'text/javascript', '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg'};
const server = http.createServer((req, res) => {
  const want = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if(!want.startsWith(ROOT) || !fs.existsSync(want) || fs.statSync(want).isDirectory()){ res.writeHead(404); return res.end(); }
  res.writeHead(200, {'content-type': TYPES[path.extname(want)] || 'application/octet-stream'}); fs.createReadStream(want).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({channel: 'chrome', headless: true});
const page = await (await browser.newContext({viewport: {width: 1600, height: 1000}})).newPage();
const errors = [];
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('console', m => { if(m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.goto(BASE + '/index.html', {waitUntil: 'load'});
await page.waitForFunction(() => typeof setSource === 'function' && typeof autoBase === 'function', null, {timeout: 60000});
await page.evaluate(() => import('/tools/harness/harness.js'));
if(probe){ console.log(JSON.stringify(await page.evaluate(probe), null, 1)); await browser.close(); server.close(); process.exit(0); }
const rows = await page.evaluate(([a, v]) => GH.run(a, v || Object.keys(GH.VARIANTS)), [algos, variants]);
const score = await page.evaluate(rs => GH.score(rs), rows);
console.log(JSON.stringify(score, null, 1));
if(jsonArg) fs.writeFileSync(jsonArg.slice(7), JSON.stringify(rows, null, 1));
if(errors.length) console.log('console errors:\n' + errors.slice(0, 10).join('\n'));
await browser.close(); server.close();
