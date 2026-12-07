// Experimental auto-tool variants, tried through the harness before they go into index.html.
const sst = (a, b, x) => { const t = Math.min(1, Math.max(0, (x-a)/(b-a))); return t*t*(3-2*t); };
// Skin qualifier weight per pixel (display Y'CbCr), centred on the skin line.
export function skinW(px, centre = 123){
  const n = px.length/4, w = new Float32Array(n), hue = new Float32Array(n);
  for(let k=0; k<n; k++){ const i = k*4, r = px[i], g = px[i+1], b = px[i+2], y = .2126*r+.7152*g+.0722*b, cb = (b-y)/1.8556, cr = (r-y)/1.5748, ch = Math.hypot(cb, cr);
    const a = Math.atan2(cr, cb)*180/Math.PI; hue[k] = a < 0 ? a + 360 : a; if(ch < .02) continue;
    const dh = Math.abs(((hue[k] - centre) % 360 + 540) % 360 - 180);
    w[k] = (1-sst(25,45,dh)) * sst(.02,.05,ch)*(1-sst(.3,.45,ch)) * sst(.1,.2,y)*(1-sst(.85,.95,y)) * (window.RATIO ? sst(.07,.11,ch/y)*(1-sst(.4,.55,ch/y)) : 1); }
  return {w, hue};
}
// Largest dense blob of skin-like pixels (box density at ~1/10 frame), then a hue mode by mean shift inside it.
export function skinBlob(px, W, H){
  const {w, hue} = skinW(px), I = new Float64Array((W+1)*(H+1));
  for(let y=0; y<H; y++){ let row = 0; for(let x=0; x<W; x++){ row += w[y*W+x]; I[(y+1)*(W+1)+x+1] = I[y*(W+1)+x+1] + row; } }
  const R = Math.round(Math.min(W, H)*.08), box = (x0, y0, x1, y1) => I[y1*(W+1)+x1] - I[y0*(W+1)+x1] - I[y1*(W+1)+x0] + I[y0*(W+1)+x0];
  let best = -1, bx = 0, by = 0;
  for(let y=R; y<H-R; y+=2) for(let x=R; x<W-R; x+=2){ const d = box(x-R, y-R, x+R, y+R); if(d > best){ best = d; bx = x; by = y; } }
  if(best < (2*R)*(2*R)*.25) return null; // under a quarter of the densest patch is skin
  const R2 = Math.round(R*(window.BLOBK||2)), ks = [];
  for(let y=Math.max(0,by-R2); y<Math.min(H,by+R2); y++) for(let x=Math.max(0,bx-R2); x<Math.min(W,bx+R2); x++){ const k = y*W+x; if(w[k] > .2) ks.push(k); }
  let sx = 0, sy = 0; for(const k of ks){ sx += w[k]*Math.cos(hue[k]*Math.PI/180); sy += w[k]*Math.sin(hue[k]*Math.PI/180); }
  let m = Math.atan2(sy, sx)*180/Math.PI; if(m < 0) m += 360; // weighted circular mean
  let yy = 0, sw = 0; for(const k of ks){ yy += w[k]*(.2126*px[k*4]+.7152*px[k*4+1]+.0722*px[k*4+2]); sw += w[k]; }
  return {hue: m, ire: 100*yy/sw, at: [bx/W, 1-by/H], n: ks.length};
}
export function autoSkin2(){
  S.skinRot = 0; S.skinSat = 1; const s0 = skinBlob(scopeNow(), SW, SH); if(!s0) return null;
  S.skinHue = s0.hue; S.skinRot = Math.max(-30, Math.min(30, 123 - s0.hue));
  for(let it=0; it<2; it++){ const s = skinBlob(scopeNow(), SW, SH); if(s) S.skinRot = Math.max(-30, Math.min(30, S.skinRot + 123 - s.hue)); }
  return s0;
}
// WB variants
export function neutralSel(frac, bright){
  return px => { const c = [];
    for(let i=0; i<px.length; i+=4){ const r = Math.pow(Math.min(Math.max(px[i],0),1),2.4), g = Math.pow(Math.min(Math.max(px[i+1],0),1),2.4), b = Math.pow(Math.min(Math.max(px[i+2],0),1),2.4);
      const mx = Math.max(r,g,b), y = .2126*r+.7152*g+.0722*b; if(y < .01 || mx > .95) continue; c.push([(mx-Math.min(r,g,b))/mx - (bright ? .3*y : 0), r, g, b]); }
    c.sort((a, b) => a[0]-b[0]); const n = Math.min(c.length, Math.max(20, Math.round(c.length*frac)));
    let r = 1e-6, g = 1e-6, b = 1e-6; for(let i=0; i<n; i++){ r += c[i][1]; g += c[i][2]; b += c[i][3]; }
    return [r/n, g/n, b/n, (.2126*r+.7152*g+.0722*b)/n]; };
}
export const wbA = function gwThenNeutral(){ fitTo([1,1,1,1], false, undefined, 2); fitTo([1,1,1,1], false, neutralSel(.04), 6); };
export const wbB = function neutral10(){ fitTo([1,1,1,1], false, neutralSel(.10), 6); };
export const wbC = function neutralBright(){ fitTo([1,1,1,1], false, neutralSel(.04, true), 6); };
export const sk2 = function wbSkinBlob(){ autoWB(); autoSkin2(); };
window.EX = {skinBlob, autoSkin2, neutralSel, wbA, wbB, wbC, sk2};
