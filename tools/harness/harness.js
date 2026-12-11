// Skin / exposure / match measurement harness. Load into index.html served on localhost:
//   await import('/tools/harness/harness.js')  then  await GH.run(['none','awb','auto'])
// Uses the real engine (setSource, renderTo, readScope). Face boxes come from faces.json (macOS Vision).
const LW = [.2126, .7152, .0722];
const ycc = (r, g, b) => { const y = LW[0]*r + LW[1]*g + LW[2]*b; return [y, (b-y)/1.8556, (r-y)/1.5748]; };
const ang = (cb, cr) => { let a = Math.atan2(cr, cb)*180/Math.PI; return a < 0 ? a + 360 : a; };
const enc = v => Math.pow(Math.min(Math.max(v, 0), 1), 1/2.4), dec = v => Math.pow(Math.min(Math.max(v, 0), 1), 2.4);
// Perceptual skin hue: Oklab hue (degrees) of a linear sRGB colour. Skin sits near 40-70; green-yellow is above ~85.
const oklabHue = ([r, g, b]) => { const l = Math.cbrt(.4122214708*r + .5363325363*g + .0514459929*b), m = Math.cbrt(.2119034982*r + .6806995451*g + .1073969566*b),
  s = Math.cbrt(.0883024619*r + .2817188376*g + .6299787005*b), A = 1.9779984951*l - 2.4285922050*m + .4505937099*s, B = .0259040371*l + .7827717662*m - .8086757660*s;
  let h = Math.atan2(B, A)*180/Math.PI; return h < 0 ? h + 360 : h; };

// Degradations in scene linear. pink/green/warm/cool are WB casts; under/over are exposure; log is generic-log encoded.
const VARIANTS = {
  orig: {g:[1,1,1]}, pink: {g:[1.10,.86,1.04]}, green: {g:[.90,1.10,.88]}, warm: {g:[1.18,1,.78]}, cool: {g:[.84,1,1.22]},
  under: {g:[1,1,1], ev:-2}, over: {g:[1,1,1], ev:1.5}, log: {g:[1,1,1], log:true}, pinklog: {g:[1.08,.9,1.02], log:true, ev:-.7},
  greenX: {g:[.7,1.3,.7]}, greenXlog: {g:[.7,1.3,.7], log:true}, magXlog: {g:[1.3,.7,1.2], log:true},
};
// black-and-white photo and a stylised magenta-lit one: no natural skin to measure
const SKIP = ['u1522075469751-3a6694fb2f61.jpg', 'u1534528741775-53994a69daeb.jpg'];
const CHIP = [.18, .9]; // linear grey and white patches pasted bottom-left before the cast

async function loadImg(src){ const im = new Image(); im.src = src; await im.decode(); return im; }
function makeVariant(im, v){
  const W = 640, H = Math.round(W*im.naturalHeight/im.naturalWidth), c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'); x.drawImage(im, 0, 0, W, H);
  const s = Math.round(W*.06); CHIP.forEach((l, i) => { const e = Math.round(enc(l)*255); x.fillStyle = `rgb(${e},${e},${e})`; x.fillRect(4 + i*(s+4), H-s-4, s, s); });
  const d = x.getImageData(0, 0, W, H), p = d.data, k = Math.pow(2, v.ev || 0);
  for(let i = 0; i < p.length; i += 4) for(let j = 0; j < 3; j++){
    const l = dec(p[i+j]/255)*v.g[j]*k;
    p[i+j] = Math.round(255*(v.log ? Math.min(Math.max(Math.log2(Math.max(l, 1e-5)/.18)/16 + .41, 0), 1) : enc(l)));
  }
  x.putImageData(d, 0, 0); return {c, W, H, chipBox:[4, H-s-4, s]};
}

// Display-referred metrics of the graded frame (scope buffer, gl bottom-up rows).
function measure(face, V){
  renderTo(scopeFB, SW, SH, srcTex, {}); const px = readScope();
  const at = (u, v) => { const X = Math.min(SW-1, Math.floor(u*SW)), Y = Math.min(SH-1, Math.floor((1-v)*SH)), i = (Y*SW+X)*4; return [px[i], px[i+1], px[i+2]]; };
  // skin: cheeks and nose band of the face box (above the mouth, below the eyes); independent of the app's qualifier
  const [fx, fy, fw, fh] = face; let sx = 0, sy = 0, yy = 0, n = 0, cs = 0; const lin = [0, 0, 0];
  for(let v = fy + fh*.42; v < fy + fh*.68; v += 1/SH) for(let u = fx + fw*.22; u < fx + fw*.78; u += 1/SW){
    const q = at(u, v), [y, cb, cr] = ycc(...q), c = Math.hypot(cb, cr); if(y < .1 || y > .97 || c < .01) continue;
    sx += cb/c; sy += cr/c; yy += y; cs += c; n++; lin[0] += dec(q[0]); lin[1] += dec(q[1]); lin[2] += dec(q[2]);
  }
  const chip = l => { const [x0, y0, s] = V.chipBox, m = [0,0,0]; let k = 0;
    for(let v = (y0+s*.25)/V.H; v < (y0+s*.75)/V.H; v += 1/SH) for(let u = (x0+s*.25 + l*(s+4))/V.W; u < (x0+s*.75 + l*(s+4))/V.W; u += 1/SW){ const q = at(u, v); m[0]+=q[0]; m[1]+=q[1]; m[2]+=q[2]; k++; }
    const [y, cb, cr] = ycc(m[0]/k, m[1]/k, m[2]/k); return {ire: +(100*y).toFixed(1), chroma: +(100*Math.hypot(cb, cr)).toFixed(2)}; };
  let clip = 0; for(let i = 0; i < SW*SH*4; i += 4) if(Math.max(px[i], px[i+1], px[i+2]) >= .995) clip++;
  return {okHue: +oklabHue(lin.map(v => v/n)).toFixed(1), skinAng: +ang(sx, sy).toFixed(1), skinIRE: +(100*yy/n).toFixed(1), skinChroma: +(100*cs/n).toFixed(2), grey: chip(0), white: chip(1), clip: +(100*clip/(SW*SH)).toFixed(2)};
}

// Fixed skin metric for reporting: hue and IRE over the cheek/nose region of the Vision box, the same region measure() uses.
// Does not read the face switch, so both conditions are measured on the same pixels.
function skinInBox(face){
  renderTo(scopeFB, SW, SH, srcTex, {}); const px = readScope();
  const at = (u, v) => { const X = Math.min(SW-1, Math.floor(u*SW)), Y = Math.min(SH-1, Math.floor((1-v)*SH)), i = (Y*SW+X)*4; return [px[i], px[i+1], px[i+2]]; };
  const [fx, fy, fw, fh] = face; let sx = 0, sy = 0, yy = 0, n = 0;
  for(let v = fy + fh*.42; v < fy + fh*.68; v += 1/SH) for(let u = fx + fw*.22; u < fx + fw*.78; u += 1/SW){
    const q = at(u, v), [y, cb, cr] = ycc(...q), c = Math.hypot(cb, cr); if(y < .1 || y > .97 || c < .01) continue;
    sx += cb/c; sy += cr/c; yy += y; n++; }
  return n ? {hue: ang(sx, sy), ire: 100*yy/n} : {hue: null, ire: null};
}

const ALGOS = {
  none: () => {},
  awb: () => fitTo([1,1,1,1], false),
  wb: () => autoWB(),
  wbskin: () => { autoWB(); autoSkin(); },
  auto: () => autoBase(), // the app's one-click base correction (exposure, WB, skin)
};

export async function run(algos = ['none'], variants = Object.keys(VARIANTS), only = null){
  const faces = await (await fetch('/tools/harness/faces.json')).json(), rows = [];
  for(const [f, boxes] of Object.entries(faces)){
    if(only && !only.includes(f)) continue;
    if(SKIP.includes(f)) continue;
    const im = await loadImg('/tools/harness/img/' + f);
    for(const vn of variants){
      const V = makeVariant(im, VARIANTS[vn]);
      for(const a of algos){
        Object.assign(S, DEF, {legal:0, input: VARIANTS[vn].log ? 1 : 0, tone: VARIANTS[vn].log ? 1 : 0, guide:0}); pts.length = 0; C = clone(CDEF); bakeCurves();
        setSource(V.c, V.W, V.H);
        const name = typeof a === 'string' ? a : a.name; (typeof a === 'string' ? ALGOS[a] : a)();
        rows.push({img: f.slice(1, 14), v: vn, a: name, ...measure(boxes[0], V), exp: +S.exp.toFixed(2), temp: +S.temp.toFixed(2), tint: +S.tint.toFixed(2), skinRot: S.skinRot});
      }
    }
  }
  return rows;
}
// Score a set of rows: skin angle error vs 123, skin IRE band, grey chip chroma.
export function score(rows){
  const by = {}; for(const r of rows){ const k = r.a; (by[k] = by[k] || []).push(r); }
  const out = {};
  for(const [k, rs] of Object.entries(by)){
    const e = rs.map(r => Math.abs(r.skinAng - 123)), g = rs.map(r => r.grey.chroma), ire = rs.map(r => r.skinIRE);
    const med = a => [...a].sort((x, y) => x - y)[a.length >> 1];
    out[k] = {n: rs.length, angErrMed: +med(e).toFixed(1), angErrMax: +Math.max(...e).toFixed(1), within5: rs.filter(r => Math.abs(r.skinAng-123) <= 5).length,
      greyChromaMed: +med(g).toFixed(2), greyChromaMax: +Math.max(...g).toFixed(2), ireIn40_75: ire.filter(v => v >= 40 && v <= 75).length, clipMed: +med(rs.map(r => r.clip)).toFixed(2)};
  }
  return out;
}
// Match on real pairs: the source takes the reference's skin level, skin hue and grey ratios (not just the frame mean).
// Reference = its own Auto. Before = source Auto vs reference; after = source matched to reference.
const wrapA = a => ((a % 360) + 540) % 360 - 180;
const greyRG = px => { const m = neutralMean(px); return [m[0]/m[1], m[2]/m[1]]; };
// Low-chroma grey: neutral from pixels with spread <= LOW_GATE; falls back to greyRG when under 2% of pixels pass.
let LOW_ON = false, LOW_GATE = .3;
const greyLow = px => { const m = neutralMean(px, LOW_GATE); if(m[4] < .02) return greyRG(px); return [m[0]/m[1], m[2]/m[1]]; };
const greyT = px => LOW_ON ? greyLow(px) : greyRG(px);
const labOf = m => { const f = t => t > .008856 ? Math.cbrt(t) : 7.787*t + 16/116, [r, g, b] = m;
  const X = (.4124*r + .3576*g + .1805*b)/.9505, Y = .2126*r + .7152*g + .0722*b, Z = (.0193*r + .1192*g + .9505*b)/1.089;
  return [116*f(Y) - 16, 500*(f(X) - f(Y)), 200*(f(Y) - f(Z))]; };
const dE = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);
function stats(){ const px = scopeNow(), s = skinStats(px), m = neutralMean(px);
  return {hue: s ? s.hue : null, ire: s ? s.ire : null, rg: greyRG(px), rgLow: greyLow(px), lab: labOf(m)}; }
// Face boxes for the harness: the Vision boxes in faces.json, given to skinStats only when FACE_ON (no bridge in the browser).
let FACE_ON = false;
const injectFaces = boxes => { FACES = {gen: srcGen, boxes: FACE_ON ? boxes : []}; };
async function setupPortrait(prefix, vn){
  const faces = await (await fetch('/tools/harness/faces.json')).json(), f = Object.keys(faces).find(k => k.includes(prefix));
  const V = makeVariant(await loadImg('/tools/harness/img/' + f), VARIANTS[vn]);
  Object.assign(S, DEF, {legal:0, input: VARIANTS[vn].log ? 1 : 0, tone: VARIANTS[vn].log ? 1 : 0, guide:0}); pts.length = 0; C = clone(CDEF); bakeCurves();
  setSource(V.c, V.W, V.H); injectFaces(faces[f] || []); return faces[f] || []; }
// Source to target: skin level, then white balance (skin hue + grey ratios), then skin rotation onto the target hue.
let GREY_ROT = false, GREY_W = 1000, MATCH_GRID = [-.3,-.15,0,.15,.3]; // weight of grey-ratio error against skin degrees in the WB grid (cost = deg^2 + (W*ratio)^2)
function matchTo(T, rec){
  // No skin in the reference: app matchTo takes the grey path, so no skin rotation. Without this guard a null hue pulls skin to 0 deg.
  if(T.hue == null) return;
  for(let it = 0; it < 4; it++){ const s = skinStats(scopeNow()); if(!s) break;
    S.exp = clamp(S.exp + .8*Math.log2(Math.pow(T.ire/100, 2.4)/Math.pow(clamp(s.ire/100, 1e-3, 1), 2.4)), -3, 3); }
  const t0 = S.temp, i0 = S.tint; let best = null;
  for(const dT of MATCH_GRID) for(const dI of MATCH_GRID){
    S.temp = clamp(t0+dT, -1.5, 1.5); S.tint = clamp(i0+dI, -1.5, 1.5); S.skinRot = 0;
    const px = scopeNow(), s = skinStats(px); if(!s) continue; const rg = greyT(px);
    const cost = wrapA(s.hue - T.hue)**2 + (GREY_W*(Math.abs(rg[0]-T.rg[0]) + Math.abs(rg[1]-T.rg[1])))**2;
    if(!best || cost < best.cost) best = {cost, t: S.temp, i: S.tint}; }
  S.temp = best ? best.t : t0; S.tint = best ? best.i : i0;
  if(rec) rec.wb = stats();
  S.skinRot = 0; S.skinSat = 1; const s0 = skinStats(scopeNow()); if(!s0) return;
  S.skinHue = s0.hue; for(let it = 0; it < 3; it++){ const s = skinStats(scopeNow()); if(s) S.skinRot = clamp(S.skinRot + wrapA(T.hue - s.hue), -30, 30); }
  // Rotation vs grey: the full rotation can push greys off their reference ratios. Pick the strength (lambda of the full
  // rotation) with the lowest joint cost: skin degrees + grey ratio error, same weights as the WB grid.
  if(GREY_ROT){ const full = S.skinRot; let best = null;
    for(const lam of [1, .75, .5, .25, 0]){ S.skinRot = lam*full; const px = scopeNow(), s = skinStats(px); if(!s) continue; const rg = greyT(px);
      const cost = wrapA(s.hue - T.hue)**2 + (GREY_W*(Math.abs(rg[0]-T.rg[0]) + Math.abs(rg[1]-T.rg[1])))**2;
      if(!best || cost < best.cost) best = {cost, lam}; }
    S.skinRot = best ? best.lam*full : full; }
}
const pairDiff = (a, b) => ({greyErr: +(1000*(Math.abs(a.rg[0]-b.rg[0]) + Math.abs(a.rg[1]-b.rg[1]))).toFixed(1), greyErrLow: +(1000*(Math.abs(a.rgLow[0]-b.rgLow[0]) + Math.abs(a.rgLow[1]-b.rgLow[1]))).toFixed(1), skinOff: a.hue == null || b.hue == null ? null : +wrapA(a.hue - b.hue).toFixed(1),
  ireDiff: a.ire == null || b.ire == null ? null : +(a.ire - b.ire).toFixed(1), dE: +dE(a.lab, b.lab).toFixed(2),
  dEchroma: +Math.hypot(a.lab[1]-b.lab[1], a.lab[2]-b.lab[2]).toFixed(2)});
// Pre-rotation look (exposure + WB, skin not rotated): Auto always lands skin on 123, so it cannot show a pair difference.
const preSkin = () => { autoExposure(); autoWB(); };
export async function matchPairs(pairs){ const out = [];
  for(const [src, ref] of pairs){
    const bR = await setupPortrait(...ref); preSkin(); const T0 = stats(), fR = bR.length ? skinInBox(bR[0]) : {hue: null, ire: null};
    const bS = await setupPortrait(...src); preSkin(); const before = stats(), fB = bS.length ? skinInBox(bS[0]) : {hue: null, ire: null};
    const rec = {}; matchTo({hue: T0.hue, ire: T0.ire, rg: LOW_ON ? T0.rgLow : T0.rg}, rec); const after = stats(), fA = bS.length ? skinInBox(bS[0]) : {hue: null, ire: null};
    const fixedSkin = (b, r) => b.hue == null || r.hue == null ? null : {skinOff: +wrapA(b.hue - r.hue).toFixed(2), ireDiff: +(b.ire - r.ire).toFixed(2)};
    out.push({src: src.join(' '), ref: ref.join(' '), fixedBefore: fixedSkin(fB, fR), fixedAfter: fixedSkin(fA, fR), before: pairDiff(before, T0), wb: rec.wb ? pairDiff(rec.wb, T0) : null, after: pairDiff(after, T0), skinRot: +S.skinRot.toFixed(1), refHue: T0.hue == null ? null : +T0.hue.toFixed(1), srcHue: before.hue == null ? null : +before.hue.toFixed(1), srcHueWB: rec.wb && rec.wb.hue != null ? +rec.wb.hue.toFixed(1) : null, refIre: T0.ire == null ? null : +T0.ire.toFixed(1), srcIre: before.ire == null ? null : +before.ire.toFixed(1)}); }
  return out; }
// autoGrade over the portrait set (no file name, so the log heuristic decides): profile, summary and output metrics.
export async function runGrade(variants = Object.keys(VARIANTS)){
  const faces = await (await fetch('/tools/harness/faces.json')).json(), rows = [];
  for(const [f, boxes] of Object.entries(faces)){
    const im = await loadImg('/tools/harness/img/' + f);
    for(const vn of variants){
      const V = makeVariant(im, VARIANTS[vn]);
      Object.assign(S, DEF, {legal:0, guide:0}); pts.length = 0; C = clone(CDEF); bakeCurves();
      setSource(V.c, V.W, V.H); injectFaces(boxes);
      const r = await autoGrade();
      rows.push({img: f.slice(1, 14), v: vn, log: VARIANTS[vn].log === true, detected: r.log, profile: r.profile, summary: r.summary,
        ...measure(boxes[0], V), exp: +S.exp.toFixed(2), skinRot: +S.skinRot.toFixed(1), contrast: S.contrast,
        lv: Object.fromEntries(Object.entries(r.levels).map(([k, v]) => [k, +v.toFixed(3)]))}); }
  }
  return rows;
}
window.GH = {run, score, VARIANTS, matchPairs, runGrade, setGreyW: w => { GREY_W = w; }, setGreyRot: b => { GREY_ROT = b; }, setGrid: g => { MATCH_GRID = g; }, setLow: b => { LOW_ON = b; }, setFaces: b => { FACE_ON = b; }, setFaceW: w => { FACE_OUT_W = w; }, setupPortrait, preSkin, stats};
