# Film look: physically based emulation (for 25)

## 0. What is wrong now (index.html)
| Line | Now | Problem |
|---|---|---|
| 645-646 grain | `hash(gl_FragCoord)` white noise, same value on R,G,B, added in display space, amplitude `4y(1-y)+.15` | Tied to screen pixels, so size changes with zoom/preview quality. Mono, no per-layer size. No spatial correlation (looks like digital noise, not clumps). Wrong response curve (film grain is a function of negative density, see 2). |
| 638-642 bloom | Additive glow ×2.5 | Adds energy (frame gets brighter). Real glare is energy-conserving: `mix`, not `+`. |
| hal | One slider | Needs red-dominant per-channel strength, a size in µm on the negative, and to run in scene linear before the tone curve. |
| - | No scatter/softness, gate weave, flicker/breath, print stage | These carry most of the "film" feel after colour. |

Pipeline order every serious emulator uses (agx-emulsion, Dehancer, FilmConvert):
```
scene linear -> lens bloom/glare -> exposure -> halation + emulsion scatter (linear, per channel)
-> negative density curve (log) -> GRAIN (in density) -> print curve (2383/3513) -> display
-> gate weave + flicker (per frame) -> vignette (linear, before print ideally)
```

## 1. Frame geometry (converts µm to pixels)
| Format | Gate width mm | µm per px @1920 | @3840 |
|---|---|---|---|
| Super 35 | 24.89 | 12.96 | 6.48 |
| 35mm Academy | 21.95 | 11.43 | 5.72 |
| Super 16 | 12.52 | 6.52 (grain looks 2.0x S35) | 3.26 |
| 16mm | 10.26 | 5.34 (2.4x) | 2.67 |
| Super 8 | 5.79 | 3.02 (4.3x) | 1.51 |
`px = µm / (gateWidth_mm*1000 / imageWidth_px)`. Every spatial effect below must use this, never `gl_FragCoord` raw. A "Format" dropdown (S35/S16/S8) is the single most useful grain control (FilmConvert does exactly this).

## 2. Grain
Physics: Selwyn law, density RMS granularity `σ_D = sqrt(a·D / (2A))` (a = grain area, A = sampling area). So noise std in density grows with sqrt of negative density. Thin (underexposed) negative printed up looks grainier because the print stage amplifies it.

spektrafilm/agx-emulsion defaults (physically fitted, GPL code, numbers free to reuse):
| Param | Value | Meaning |
|---|---|---|
| particle_area_um2 | 0.2 | silver halide crystal area |
| particle_scale (R,G,B layer) | 1.6, 1.6, 3.2 | blue-sensitive layer has ~2x bigger grains |
| uniformity | 0.97, 0.99, 0.97 | |
| blur (px) | 0.65 | dye clouds are soft, not sharp pixels |
| blur_dye_clouds_um | 1.0 | |
| micro_structure | sigma 0.2, 30 | lognormal clumping |
| density_min | 0.03 | |

GPU recipe (cheap, close to that model):
```
// per channel c, in negative-density (log) space, uv in image pixels (not screen)
n_c = sum over 2-3 octaves of gaussian noise texture, octave scale ~ grainSize_px * layerScale_c
n_c = blur(n_c, 0.65 px)                       // soft dye clouds
// channel correlation ~0.5 (layers are stacked, partly shared): n_c = 0.7*n_c + 0.3*n_shared
σ_c = amount * k_c * sqrt(clamp(D_neg_c, Dmin, Dmax))     // k = (1, 1, 1.4) blue strongest
logE_c += σ_c * n_c                            // add in log/density, i.e. multiply in linear
```
- New seed every frame (24 fps); static grain is the classic "fake" tell.
- Grain size: S35 at HD ≈ 0.6-1.5 px clumps; S16 ≈ 1.5-3 px; S8 ≈ 3-6 px.
- Relative amount by stock (estimate from Kodak datasheet RMS granularity ranking): 50D 1.0, 250D 1.3, 200T 1.3, 500T 1.8, push +1 ≈ x1.4.
- Dehancer grain controls worth copying: Amount, Size, response by Shadows/Mids/Highlights, Format (35/16/8), "Grain in shadows only" via density.
- Reference papers: Newson, Delon, Galerne "Realistic Film Grain Rendering" IPOL 2017 (Boolean model, resolution-free); AV1 Film Grain Synthesis (auto-regressive lag 3 + piecewise-linear intensity scaling, the cheap real-time model): Norkin & Birkbeck, DCC 2018.

## 3. Halation (light reflecting off the film base back into the red layer)
spektrafilm defaults:
| Param | Value |
|---|---|
| halation_strength R,G,B | **0.05, 0.015, 0.0** (5% red, 1.5% green, no blue) |
| first sigma | 65 µm (≈ 5 px @HD S35, 10 px @UHD) |
| bounces | 3 Gaussians, widths σ·sqrt(k), each ×0.5 decay |
| renormalise | yes: `out = (x + s·blur(x)) / (1 + s)` (energy-conserving) |
| in-emulsion scatter core µm | 2.2, 2.0, 1.6 (Gaussian) |
| scatter tail µm | 9.3, 9.7, 9.1 (exponential), weight 0.78, 0.65, 0.67 |
```
// scene linear, BEFORE tone curve. No hard threshold needed: only bright areas produce a visible halo.
H_c = Σ_{k=1..3} 0.5^(k-1) * gauss(lin_c, σ=65µm·sqrt(k))
lin_c = (lin_c + s_c * H_c) / (1 + s_c)
```
- If the input is display-referred and clipped, reconstruct highlights first: boost above ~0.9 by +1-2 EV with a soft knee (spektrafilm boost_ev/protect_ev) or halation looks weak.
- CineStill 800T (no rem-jet) look: red strength 0.15-0.3, green 0.03, sigma 1.5-2x. Normal Vision3 (rem-jet): subtle, 0.02-0.05.
- UI: Amount (scales s), Size (scales σ), optional Hue (red -> orange, Dehancer has it).

## 4. Bloom / glare (lens + diffusion, not film)
- Energy-conserving: `out = mix(lin, blurWide(lin), k)`, k = 0.01-0.06 (spektrafilm glare percent 0.03).
- Kernel: sum of mip-chain blurs (Kawase/dual filter), 5-6 levels, weight falling ~0.5 per level; gives long tail like real glare. Do in scene linear.

## 5. Emulsion softness
Film is never pixel-sharp. Scatter core ~2 µm + tail ~9 µm = ~0.2 px core, ~0.7 px tail @HD S35. Apply as per-channel blur in linear (blue sharpest core 1.6 µm). Optional DIR edge effect: unsharp mask amount 0.2-0.5, sigma 10-20 µm (agx `apply_unsharp_mask`). This mix (soft + slight edge contrast) reads as "film" more than grain does.

## 6. Density curves (negative + print)
Cineon/printing density:
```
cv (0-1023), 0.002 density per cv, negative gamma 0.6:
lin = 10^((cv - 685) * 0.002 / 0.6)     // 685 = ref white (90%), 95 = ref black; 300 cv per decade, ~90 cv per stop
```
| Stage | Gamma | Dmin | Dmax | Notes |
|---|---|---|---|---|
| Camera negative (Vision3) | ~0.55-0.65 | ~0.15 + orange mask | ~2.5+ | ~14 stops latitude, long straight line |
| Print film 2383 / 3513 | ~2.6-3.0 | ~0.06 | ~4.0 | S-shaped; sets the contrast, blacks, highlight roll |
| System (neg × print) | ~1.5-1.7 | | | contrast boost the eye expects from film |

Print sigmoid per channel (good fit for a shader):
```
logE = log10(lin) + offset_c            // printer lights: offset per channel = colour balance (1 printer point = 0.025 logE)
D_c  = Dmin + (Dmax - Dmin) / (1 + exp(-k_c (logE - x0_c)))
T_c  = 10^(-D_c)                         // transmission = display linear, then normalise so 18% grey -> ~0.10
```
Slightly different k_c/x0_c per channel give the film crossover (cool shadows, warm highlights) for free. Printer lights (RGB offsets in 0.025 logE steps) are the authentic film colour-timing control; copy as "Printer points" in the UI (Resolve has printer-light controls in the Primaries/Offset area; check its manual for key mapping).

## 7. Gate weave, flicker, breath
| Effect | Model | Range |
|---|---|---|
| Gate weave | per-frame translation = low-pass filtered noise (1-3 Hz), x and y independent, y smaller | camera 35mm ≈ 0.05-0.1% of frame width (≈1-2 px @HD); projection prints 2-4x more; S8 0.3-0.5% |
| Flicker | per-frame exposure noise | ±0.01-0.03 EV, low-pass ~2-5 Hz |
| Film breath (Dehancer) | per-frame random small density/colour change per channel | ±0.005-0.02 density per channel |
| Vignette | `lin *= cos(θ)^4`, θ from lens FOV; or smooth radial falloff | -0.3 to -1.0 EV at corners |

## 8. Free / clean-licence LUT sources
| Source | Licence | What | URL |
|---|---|---|---|
| EditorHub originals | CC0 | already bundled | https://editor-hub.com/assets/luts |
| FreshLUTs | per-LUT, many CC0 | Kodak 2383 D60 Rec709 2.4 (CC0) | https://freshluts.com/luts/1968 |
| FreshLUTs | CC0 | Kodak 2383 for V-Log | https://freshluts.com/luts/109 |
| G'MIC film emulation (via Film-Luts repo) | MIT repo, G'MIC CeCILL | already bundled, 13³ (too coarse for print curves: prefer 33³) | https://github.com/YahiaAngelo/Film-Luts |
| RawTherapee film simulation HaldCLUTs (Pat David) | CC BY-SA 4.0 | ~300 film stocks, HaldCLUT -> convert to .cube | https://rawpedia.rawtherapee.com/Film_Simulation |
| spektrafilm / agx-emulsion | GPL-3 (code). Generate LUTs offline with it; generated images are outputs, check before bundling | physically simulated stocks + prints | https://github.com/andreavolpato/agx-emulsion |
Do not bundle Resolve's built-in film LUTs or ARRI look files (not redistributable).

Better than more LUTs: build 2-3 negative+print pairs procedurally (section 6) so grain sits in density and printer points work. LUTs can't carry grain/halation.

## Sources
- spektrafilm params (halation, grain): https://github.com/andreavolpato/spektrafilm/blob/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc/src/spektrafilm/runtime/params_schema.py
- agx-emulsion optics/grain: https://deepwiki.com/s3ththompson/agx-emulsion/2.4-optical-effects:-halation-scattering-grain , https://github.com/andreavolpato/agx-emulsion
- Newson et al. 2017, Realistic Film Grain Rendering, IPOL: https://www.ipol.im/pub/art/2017/192/
- AV1 film grain synthesis: Norkin & Birkbeck, "Film Grain Synthesis for AV1 Video Codec", DCC 2018
- Cineon: Kodak "Conversion of 10-bit log film data to 8-bit linear or video data" (685/95, 0.002 D/cv, γ 0.6)
- LUT pages listed in table 8.
- Gate-weave/flicker/print gammas: practitioner ranges, not standards; tune by eye.
