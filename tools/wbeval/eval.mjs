// White-balance eval on real frames. Frames: oN.png (camera-balanced) plus oN-warm/-cool/-green/-mag.png casts made with
// ffmpeg colortemperature 4000/9500 and colorchannelmixer. Score: linear R/G, B/G of auto(cast) vs the uncast frame.
// Run: WB_FRAMES=<dir> MODE=full|wb [EST=cur|gw|ge|wp|sog] node tools/wbeval/eval.mjs   (frames are the owner's, not in git)
// WB eval on real frames: auto grade a cast copy, compare its colour balance with the uncast original.
import { createRequire } from 'node:module'; import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..'), D=(process.env.WB_FRAMES || path.join(ROOT, 'tools/wbeval/frames'))+'/';
const PAGE = process.env.GH_PAGE || 'index.html';
const { chromium } = createRequire(ROOT+'/tools/e2e/package.json')('playwright-core');
const srv = http.createServer((q,r)=>{let u=decodeURIComponent(new URL(q.url,'http://x').pathname); if(u==='/index.html') u='/'+PAGE; const f=u.startsWith('/tmp/')?u:path.join(ROOT,u); if(!fs.existsSync(f)||fs.statSync(f).isDirectory()){r.writeHead(404);return r.end();} r.writeHead(200,{'content-type':f.endsWith('.html')?'text/html':'application/octet-stream'}); fs.createReadStream(f).pipe(r);});
await new Promise(r=>srv.listen(0,'127.0.0.1',r));
const b = await chromium.launch({channel:'chrome'}); const p = await b.newPage({viewport:{width:1440,height:900}});
await p.goto(`http://127.0.0.1:${srv.address().port}/index.html?ui=pro`); await p.waitForTimeout(800);
await p.evaluate(e=>{window.__EST=e;}, process.env.EST||'cur'); await p.addScriptTag({path: path.join(ROOT, 'tools/wbeval/est.js')});
const load = async f => { await p.setInputFiles('#file', D+f); await p.waitForFunction(n=>document.querySelector('#toast').textContent.includes(n), f, {timeout:15000}); await p.click('#resetBtn'); await p.waitForTimeout(300); };
const bal = () => p.evaluate(() => { const px = scopeNow(); let r=0,g=0,b=0,n=0; for(let i=0;i<px.length;i+=4){ const R=Math.pow(Math.max(px[i],0),2.4),G=Math.pow(Math.max(px[i+1],0),2.4),B=Math.pow(Math.max(px[i+2],0),2.4), y=.2126*R+.7152*G+.0722*B; if(y<.01||y>.85) continue; r+=R; g+=G; b+=B; n++; } return [Math.log(r/g), Math.log(b/g)]; });
const auto = () => p.evaluate(async (m) => { if(m==='wb'){ autoWB(); return [S.temp,S.tint,S.exp]; } if(window.autoGrade) await window.autoGrade(); else autoBase(); return [S.temp, S.tint, S.exp, S.input, S.contrast, S.skinRot]; }, process.env.MODE||'');
const files = fs.readdirSync(D).filter(f=>/^o\d+\.png$/.test(f)).sort(); const rows = [];
for (const o of files) {
  await load(o); const ref = await bal();
  for (const v of ['', '-warm','-cool','-green','-mag']) {
    const f = o.replace('.png', v+'.png'); await load(f); const before = await bal(); const s = await auto(); const after = await bal();
    const e = a => 100*Math.hypot(a[0]-ref[0], a[1]-ref[1]);
    rows.push({f, before: +e(before).toFixed(1), after: +e(after).toFixed(1), temp: +s[0].toFixed(2), tint: +s[1].toFixed(2), x: s.slice(3).map(v=>+(+v).toFixed(2)).join(" ")});
  }
}
for (const r of rows) console.log(r.f.padEnd(14), 'cast', String(r.before).padStart(5), '-> auto', String(r.after).padStart(5), ' temp', r.temp, 'tint', r.tint, r.x||"");
const med = a => a.sort((x,y)=>x-y)[a.length>>1];
console.log('SUMMARY median before', med(rows.map(r=>r.before)), 'after', med(rows.map(r=>r.after)), 'worst after', Math.max(...rows.map(r=>r.after)), 'improved', rows.filter(r=>r.after<r.before).length+'/'+rows.length);
await b.close(); srv.close();
