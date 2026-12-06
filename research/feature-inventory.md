# Feature inventory (Gemini read of index.html, 2026-12-06; spot-checked, see gap-analysis.md)

FEATURES, STEPS, CONTROLS, SCOPES, SHORTCUTS & EXPORTS (inbox/27661/index.html)

Navigation & Steps
- Modes (#modes: Base correction, Shot matching, Final grading): L217, L1401 — switches active step group.
- Step tabs (#tools [data-go]) & Next buttons: L243, L308, L1405 — switches page (convert, exposure, skin, match, colour, look, fx) and sets page overlay.
- Step bypass switches ([data-off]): L308, L704, L1411 — effective() resets bypassed step keys to defaults; skips curves/pts/LUT in shader.

Media, Transport & Viewer
- Open file (#file) & Drag-and-drop (#drop): L208, L269, L1255, L1289 — uploads image/video as RGBA8 UNSIGNED_BYTE texture, or parses .cube/.json.
- Test chart (#chartBtn): L209, L1228 — generates 1920x1080 2D canvas with ramps, 11-step greyscale, 12 patches, hue bar, sky/skin gradient.
- Video transport (#transport: #playBtn, #scrub, #tc): L211, L1262, L1883 — muted looping <video> re-uploaded to srcTex each animation frame.
- Preview quality (#pq: Full 1, Half 0.5, Quarter 0.25): L253, L1245 — scales WebGL canvas resolution; PNG exports force Full.
- Compare (#cmpBtn: Compare / Split / Original): L258, L653, L1430 — replaces v_uv.x < u_split with ungraded src + 1px white divider; drag moves split.
- Pixel readout (#readout): L268, L1506 — samples scopeBuf under cursor, displays graded RGB and Rec.709 luma Y.
- Reset all (#resetBtn), Undo (#undoBtn), Redo (#redoBtn): L220, L1216, L1429 — 300-step JSON snapshot stack (excludes view/guide/split/wf state).
- DaVinci Resolve OFX bridge (?resolve: #cancelRes, #applyRes): L224, L1835 — reads GHF1 RGB16F frame, sends GHL1 zlib uint16-delta 65^3 LUT + grade JSON.

Step 1: Convert (convert)
- From profile (#input, 19 camera/log profiles): L309, L395, L487, L507 — 1D log-to-scene-linear decode (toLin) + 3x3 D65 gamut matrix (u_gamut) to Rec.709.
- Levels (#legal: Video limited 64-940 / Still full): L310, L510, L1418 — undoes limited-range scaling via (c*876+64)/1023; hidden when input < 2.
- Tone curve (ACES 2.0) (tone, 0..1): L374, L556, L565 — aces2() on max(R,G,B) + highlight desaturation >0.6, mixed with clamped linear, then pow(..., 1/2.4).

Step 2: Exposure (exposure)
- Exposure (exp, -4..4 EV): L1366, L558 — multiplies scene-linear RGB by exp2(u_exp).
- Shadows / Midtones / Highlights (shExp, midExp, hiExp, -2..2): L1367, L560 — quadratic weights over log2(Y/0.18) from -6 to +3 stops multiplying linear RGB.

Step 3: Balance and skin (skin)
- Warmth (temp, -1..1) & Tint (tint, -1..1): L1370, L562 — scales scene-linear RGB by (1+0.25*temp, 1-0.2*tint, 1-0.25*temp).
- Auto white balance (#awbBtn): L322, L1283, L1644 — 4-pass iterative solver on scopeBuf linear means to equalize R/G and B/G ratios to neutral.
- Pick on image (#pickBtn, max 4 point grades #pts + Remove): L322, L597, L1477, L1513 — HSV hue key (width 0.08, sat >0.04); drag sets dh/dv, Shift+drag sets ds.

Step 4: Shot matching (match)
- Load reference shot (#refBtn, #matchFile, #refImg): L328, L264, L1279 — shows reference image side-by-side in #view.sbs.
- Match exposure and balance (#matchBtn): L328, L1635 — 4-pass iterative fit of exp, temp, tint to 256px reference linear RGB and luma means.

Step 5: Colour (colour) & Curves (#curvesP)
- 4 Colour wheels (Lift, Gamma, Gain, Offset: 2D ball + master + RGB delta): L333, L571, L712, L1321 — Cb/Cr ball to RGB in display space: offset, lift (preserves 1), gain (preserves 0), gamma pow(..., exp(-g)).
- Contrast (contrast, 0.5..1.5) & Pivot (pivot, 0.2..0.8): L1375, L573 — (d - pivot)*contrast + pivot.
- Saturation (sat, satS, satM, satH, 0..2): L1377, L574 — luma mix(Y, d, ...) globally and with quadratic display-luma weights.
- Curve editor (#cc: Y, R, G, B, Hue/Hue, Hue/Sat, Lum/Sat, #cin/#cout, #cReset): L274, L430, L586, L692, L974 — GIMP cubic Bezier splines (<=16 pts) baked to 4096x8 R32F tex; Y->RGB, HSV HH +-90 deg, HS/LS 0..2x.
- Click & grade (#cgBtn): L251, L1471 — samples pre-curve luma at pointer, adds Y and LS curve points; vertical drag edits Y, horizontal edits LS.

Step 6: Look (look)
- Film look (#look: None, Warm Negative, Silver Retain, Sodium Night, Pastel Print) & Film colour (lookAmt, 0..1): L339, L535, L1372 — preset tint ramps, desaturation, and smoothstep S-curve.
- Film density (density, 0..1): L576, L1373 — darkens saturated pixels by 1-0.5*density*S and boosts sat by 1+0.35*density*S (S=max-min).
- LUT library (#libCat, #libQ, #libList), Load .cube (#cube), No LUT (#noLut): L341, L1525, L1551 — fetches raw-deflated .cube.z or bridge file; parses 3D .cube (2..129) to RGB16F 3D texture.
- LUT Mix / Luma mix / Colour mix / Sat / Contrast (lutMix, lutLuma, lutColor, lutSat, lutCon): L1381, L581 — 3D LUT lookup, contrast/sat, then blends luma yl and chroma (l-yl) separately.

Step 7: Effects (fx)
- Grain (grain, 0..1): L1386, L640 — per-pixel TPDF spatial hash noise weighted by 4*y*(1-y)+0.15, animated per frame via u_seed.
- Bloom (bloom, 0..1): L1387, L633 — 36-tap radial sum of source luma >0.75 added in warm white (1, 0.96, 0.9).
- Halation (hal, 0..1): L1388, L627 — 24-tap radial sum of source luma >0.75 added in orange-red (1, 0.32, 0.12).
- Vignette (vig, 0..1): L1389, L639 — aspect-corrected radial smoothstep(1.1, 0.25, len) darkening.
- Effects off while playing (#fxLite): L349, L845 — forces u_spatial=0 during active video playback.
- Output dither (automatic): L652, L845 — 1 LSB TPDF noise when no guide overlay is active.

Scopes & Overlays
- Exposure false colour ([data-ov="1"], #gbar, auto on Exposure step): L255, L465, L644, L1061 — 13 display-luma bands + 18% grey target arrow on Y curve.
- Skin tones overlay ([data-ov="2"], #skinKey, auto on Skin step): L256, L616, L646, L1106 — CbCr angle around 123 deg (green/yellow/magenta) + 19 deg target on HH curve.
- Hidden overlays via Z (u_guide 3, 4, 5): L649, L1457 — 3: 5-zone luma (Click & grade); 4: HSV hue isolation of last point (Pick); 5: highlight >0.75 mask (Effects).
- Scopes (#scopesP: Waveform / RGB parade #wf, Vectorscope #vs, Histogram #hist): L292, L770, L870, L1424 — GPU instanced point-splat + 1-exp tone-map (CPU fallback); visible only on colour page with no overlay.
- Curve background histograms (HIST): L993 — 256-bin smoothed sqrt histogram plotted behind Y, R, G, B, and LS curves.

Shortcuts & Control Interactions
- Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z, Cmd/Ctrl+O, Cmd/Ctrl+E: L1699 — Undo, Redo, Open file, Export 65-pt .cube.
- Space, B, P/U, G/R, Z, Esc: L1703 — Play/pause, Cycle Compare, Toggle Pick, Toggle Click & grade, Toggle context overlay, Exit tool/menu/deselect.
- E, T, C, S, D, W: L1437, L1707 — HUD viewer-drag tools (Exp/Sh/Mid/Hi; Temp/Tint; Contrast/Pivot; Sat/S/M/H; Density; Gamma/Offset wheels); repeat cycles, Shift=0.1x.
- Alt/Option+Click image, Curve Arrows/Delete/Backspace/click-point, Slider dblclick/wheel/num-drag: L1167, L1189, L1206, L1306 — add point, nudge/delete point, reset/fine-adjust controls.

Export & Menu (#exportBtn, #menu)
- Still image (png) & Batch stills (batch): L228, L1614, L1620 — renders at full res with spatial FX & dither (no guides/split) to PNG downloads.
- LUT 65 point & 33 point (.cube): L230, L1587 — evaluates shader over float 3D lattice (data=true, spatial FX excluded).
- Save grade / Load grade (.json): L233, L1654 — serializes S, pts, C, and LUT (bundled path or embedded .cube text).
- Run self-test (test / ?selftest): L236, L1723, L1893 — tests identity LUT, spline parity, wheel math, 65^3 LUT round-trip, skin overlay, camera log CVs, S-Gamut3.Cine matrix.

ABSENT COLOURIST-EXPECTED FEATURES
- Video export / rendering (no graded video encoder; only PNG stills and .cube LUTs).
- True HDR / >8-bit source upload & output (images/video upload as UNSIGNED_BYTE; fixed Rec.709 gamma 2.4 SDR output; no Rec.2020/P3/PQ/HLG output).
- Power windows / geometric shapes, spatial masks, feathering, or planar/point tracking.
- Full HSL/3D qualifier (no matte preview, blur/denoise, clean black/white, invert, or luma/sat gating on point grades; fixed width 0.08).
- Node graph / multiple serial or parallel layers / layer blend modes / shared or compound nodes (fixed single-pass pipeline).
- Keyframing or dynamic grading across video frames.
- Persistent scopes across all steps (scopes are hidden on Convert, Exposure, Skin, Match, Look, Effects, and whenever an overlay is active).
- Missing scope modes/controls (no CIE chromaticity, RGB overlay waveform, gamut/legal-range warning, or adjustable scope gain/graticule/units).
- Missing grading tools (no HDR/Log wheels, Printer Lights, RGB Channel Mixer, Color Warper, or Hue-vs-Lum / Sat-vs-Sat curves).
- .cube limitations (no 1D LUT support; DOMAIN_MIN/MAX != 0/1 is ignored).
- Spatial restoration/detail tools (no noise reduction, sharpening, blur, midtone detail, or chromatic aberration removal).
- Stills gallery, wipe-over-reference shot matching (Match uses whole-frame mean and side-by-side <img> without wipe or reference scopes), or color-chart auto-match.
- Viewer zoom/pan, crop/transform/stabilization/aspect blanking, output levels selector, or non-PNG still exports (TIFF/EXR/DPX/JPEG) / ASC-CDL support.
