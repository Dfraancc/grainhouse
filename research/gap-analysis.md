# Gap analysis: what a colourist expects vs Grainhouse (for b1)

Method: Gemini inventory of index.html (every control with line), spot-checked by hand. Lines refer to index.html as of 2026-12-06. Details for fixes are in research/skin-exposure.md, film-look.md and ux-benchmark.md.

## Ranked: impact on "does it work like a real tool" (1 = fix first)
| # | Gap | Evidence (line) | Why it matters | Owner | Effort |
|---|---|---|---|---|---|
| 1 | **No local skin correction**: Skin step = global Warmth/Tint only; Pick point grades use fixed HSV width 0.08 | 563, 597 | Owner's #1 complaint (skin stays pink). Pink skin needs a skin-qualified hue rotation toward 123°, luma kept. | a5 | M |
| 2 | **Skin metric mismatch**: HSV hue target 18.7° (1052) vs vectorscope angle 123° (614) | 614, 1052 | The guide and the correction disagree, so "fix until yellow" never converges | a5 | S |
| 3 | **WB gains not luma-normalised, not a CAT** | 563 | Tint changes brightness; balance looks "off" vs Resolve/Lightroom | a5 | S |
| 4 | **Exposure hard-clips when Tone is off** (`min(lin,1.)`) | 568 | +EV slams highlights, unlike any real exposure control | a5 | S |
| 5 | **8-bit pipeline in**: source uploaded as RGBA8 / UNSIGNED_BYTE | 690 | Log footage in 8 bits bands after a strong grade; pros expect 10-bit+. Browser video decode is 8-bit; stills (16-bit PNG/TIFF/EXR) and OFX frames (RGB16F, already float) can be float. At least use float textures for still and OFX paths. | 29 + a5 | M |
| 6 | **Scopes computed from 8-bit readback** | 766, 770 | Waveform shows combing/quantised lines; values under the probe are 8-bit | 67 + 29 | S-M |
| 7 | **Grain is screen-pixel white noise** (mono, display space, size changes with zoom/preview quality) | 645-646 | Reads as digital noise, the opposite of film | 25 | M |
| 8 | **Halation/bloom not physical**: thresholded display luma >0.75, additive (energy grows) | 627-642 | Glows look like a filter, not film | 25 | M |
| 9 | **No probe readout in stops/IRE/skin angle**; readout = graded RGB + luma only | 1506 | Pros judge exposure in stops and IRE; skin by angle | 67 | S |
| 10 | **No wipe against reference / stills gallery**; Match is whole-frame mean vs side-by-side <img> | 1635, 264 | Shot matching is the daily job; mean-matching ignores skin and highlights | a5 + 67 | M |
| 11 | **No windows/masks or tracking** | - | Every real grade uses at least a vignette window or face window. A single soft ellipse window (feather, invert, inside/outside exposure+sat) covers 80% of use | a5 + 67 | L |
| 12 | **No qualifier with matte view** (HSL keyer, clean black/white, blur, Shift+H highlight) | 597 | Skin and sky isolation depend on it | a5 + 67 | M |
| 13 | **No print stage / printer points**; looks are hand-written ramps (535-555), LUT library mostly 13³ G'MIC | 535, luts/ | "Film look" without a negative+print model and density-space grain reads as preset | 25 | M |
| 14 | **No HDR/log wheels zone falloff, no Color Warper, no Hue-vs-Lum, Sat-vs-Sat curves** | 559, 274 | Colourists reach for Hue-vs-Lum on skin/sky constantly | a5 | M |
| 15 | **Video export missing** (PNG stills + .cube only) | 1614, 1587 | OK if the product is "grade in app, apply LUT in Resolve"; say that clearly in UI. LUT export excludes grain/halation (stated at 1608), so the Resolve path loses the film effects: an OFX that renders grain/halation natively would close this | 29 | L |
| 16 | **No keyframes / per-shot grades** | - | Fine for v1 if the Resolve node is the workflow | - | - |
| 17 | **Output fixed Rec.709 2.4**, no P3/Rec.2020/PQ | 568 | Low priority for SDR YouTube work; note in docs | - | - |
| 18 | **.cube parser ignores DOMAIN_MIN/MAX, no 1D LUTs** | 1551 | Some camera LUTs (log->709 with shaper) load wrong silently. Detect and warn at minimum | 25 | S |
| 19 | **No noise reduction / sharpening / midtone detail** | - | Expected but heavy; skip for now, use Resolve NR | - | - |
| 20 | **No ASC-CDL export** | - | Cheap win for pro hand-off (slope/offset/power/sat already map to gain/offset/gamma/sat) | a5 | S |

Effort: S < half day, M 1-2 days, L > 2 days.

## Suggested order
1. Correctness that the owner hit: #1-4 (a5), all S/M.
2. Trust in measurement: #5-6, #9 (float source for stills/OFX, float scope readback, probe in stops/IRE/angle).
3. Film credibility: #7-8, #13 (25).
4. Daily-job tools: #10, #12, #14, then #11 window.
5. Hand-off clarity: #15 (UI states "LUT carries colour only; film effects need the OFX"), #18, #20.

## What already works and should be kept
- Camera log decodes are real published formulas (486-503), 19 profiles + gamut matrices: solid.
- Exposure math itself is correct scene-linear `exp2(EV)` (558); zone split by stops from grey (559) is the right idea.
- 65³ LUT export from the same shader, self-tests (`?selftest`), OFX bridge with 16-bit float frames, 300-step undo.
- HUD drag tools (E/T/C/S/D/W) with Shift fine: a good keyboard-first base.

## Notes on the inventory
- Gemini also claimed scopes hide on most steps; `#scopesP` is never hidden in JS (no match), so treat as unverified. 67 should check by eye.
- Full Gemini inventory: research/feature-inventory.md
