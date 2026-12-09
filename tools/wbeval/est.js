(() => {
const EST = window.__EST; if(!EST || EST === 'cur') return;
const lin = v => Math.pow(Math.min(Math.max(v,0),1), 2.4);
function est(px){
  const W = SW, H = SH, n = W*H, R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), ok = new Uint8Array(n);
  for(let k=0;k<n;k++){ R[k]=lin(px[k*4]); G[k]=lin(px[k*4+1]); B[k]=lin(px[k*4+2]); const mx=Math.max(R[k],G[k],B[k]), y=.2126*R[k]+.7152*G[k]+.0722*B[k]; ok[k] = mx < .95 && y > .005 ? 1 : 0; }
  const out = [0,0,0];
  if(EST === 'gw'){ let c=0; for(let k=0;k<n;k++) if(ok[k]){ out[0]+=R[k]; out[1]+=G[k]; out[2]+=B[k]; c++; } }
  if(EST.startsWith('ge')){ const p = 6; for(let y=1;y<H-1;y++) for(let x=1;x<W-1;x++){ const k=y*W+x; if(!ok[k]||!ok[k+1]||!ok[k+W]) continue;
      const d = [R,G,B].map(C => Math.hypot(C[k+1]-C[k-1], C[k+W]-C[k-W])); for(let c=0;c<3;c++) out[c] += Math.pow(d[c], p); }
    for(let c=0;c<3;c++) out[c] = Math.pow(out[c], 1/p); }
  if(EST === 'wp'){ const idx=[]; for(let k=0;k<n;k++) if(ok[k]) idx.push(k); idx.sort((a,b)=>(R[b]+G[b]+B[b])-(R[a]+G[a]+B[a])); const m=Math.max(10, idx.length*.03|0); for(let i=0;i<m;i++){ const k=idx[i]; out[0]+=R[k]; out[1]+=G[k]; out[2]+=B[k]; } }
  if(EST === 'sog'){ const p=4; for(let k=0;k<n;k++) if(ok[k]){ out[0]+=R[k]**p; out[1]+=G[k]**p; out[2]+=B[k]**p; } for(let c=0;c<3;c++) out[c]=Math.pow(out[c],1/p); }
  const s = out[1] || 1e-6; return [out[0]/s, 1, out[2]/s, .2];
}
neutralMean = est; window.__estFn = est;
})();
