# Skin tone and exposure: how pro tools do it (for a5)

## 0. Why Grainhouse skin stays pink (found in index.html)
| Line | Problem | Fix |
|---|---|---|
| 563 `lin *= vec3(1+.25*temp, 1-.2*tint, 1-.25*temp)` | Skin step only has global Warmth/Tint. Pink skin is a *local* hue error (skin hue ~95-112° instead of 123°). A global tint that fixes it turns the whole frame green. Also gains are not luma-normalised: Tint changes brightness. | Add a skin-qualified hue rotation (section 2). Normalise WB gains: `g /= dot(g, LW)`. Better: Bradford CAT (section 3). |
| 1052 `SKIN_IDEAL = .052` (HSV hue 18.7°) vs 614 vectorscope angle 123° | Two different hue spaces for the same target. HSV hue of skin depends on saturation and gamma; the vectorscope angle does not. | Use one metric everywhere: angle `atan2(Cr, Cb)` in BT.709 Y'CbCr of the display-encoded signal. |
| 584-591 hue curve in HSV of display RGB | HSV hue rotation changes luma (rotating red toward yellow brightens). Pro tools keep luma. | Rotate in CbCr plane, keep Y'. |
| 568 `mix(min(lin,1.), tm, u_tone)` | With Tone off, exposure hard-clips at 1.0. +1 EV slams highlights. Real tools roll off. | Always run a shoulder (ACES2 or a soft knee) after exposure; never `min(lin,1)`. |

## 1. Vectorscope skin line: the numbers
Y'CbCr from display-encoded R'G'B' (BT.709):
```
Y' = 0.2126R' + 0.7152G' + 0.0722B'
Cb = (B' - Y') / 1.8556
Cr = (R' - Y') / 1.5748
angle = atan2(Cr, Cb) in degrees (0° = +Cb, 3 o'clock; CCW positive)
chroma = hypot(Cb, Cr)
```
| Target | sRGB (0-255) | angle | chroma | chroma/Y' |
|---|---|---|---|---|
| Skin line (I-line, Resolve "skin tone indicator", ~11 o'clock) | - | **123°** | - | - |
| ColorChecker light skin | 194,150,130 | 123.1° | 0.108 | 0.17 |
| ColorChecker dark skin | 115,82,68 | 122.3° | 0.079 | 0.23 |
| Typical "pink" skin | 217,153,166 | ~92° | 0.12 | 0.19 |
| BT.709 red primary | 255,0,0 | 103° | - | - |
| BT.709 yellow | 255,255,0 | 167° | - | - |
| BT.709 magenta | 255,0,255 | 50° | - | - |

Reading: angle < ~115° = too magenta/pink; > ~135° = too yellow/green. All complexions share the angle (melanin changes luma + chroma, not hue). Healthy band 118-130°; 113-145° "acceptable" (matches the app's indicator at line 616).

## 2. Skin correction algorithm (Resolve qualifier + Hue vs Hue / Color Warper, automated)
Resolve workflow: neutralise WB first (global), then HSL qualifier on face -> hue rotate toward the line + reduce sat. Lumetri: HSL Secondary, same idea. Colourlab AI / Resolve Face Refinement: detect face, apply the same local rotation.
```
// 1. Skin weight per pixel (soft qualifier). Wide enough to include pink skin.
ang = atan2(Cr,Cb); c = hypot(Cb,Cr)
wHue  = 1 - smoothstep(25°, 45°, |ang - 123°|)        // catches 78..168°
wSat  = smoothstep(0.02, 0.05, c) * (1 - smoothstep(0.30, 0.45, c))
wLuma = smoothstep(0.10, 0.20, Y') * (1 - smoothstep(0.85, 0.95, Y'))
w = wHue * wSat * wLuma
// 2. Measure (CPU, downsampled frame, optional face box): weighted circular mean
θs = atan2(Σ w·sin ang, Σ w·cos ang);  Cs = Σ w·c / Σ w
// 3. Correct: rotate toward 123°, pull chroma toward target, keep Y'
Δθ = (123° - θs) * strength           // strength 0.7-1.0
c' = c * mix(1, Ctarget/Cs, k)        // Ctarget = 0.17*Y'skin (light) .. 0.23*Y'skin (dark), k ~0.5
(Cb,Cr) <- rotate((Cb,Cr), w·Δθ), scaled by mix(1, c'/c, w)
```
Clamp |Δθ| ≤ 30°. Apply after exposure/WB, before the look. Show "skin 96° -> 121°" in UI so the user sees it worked.

Order (all pro tools): 1) exposure, 2) global WB on a neutral (grey/white pick: gains = grey_mean / channel_mean, luma-normalised), 3) local skin hue, 4) look.

## 3. White balance done right
- Work in scene linear. Bradford chromatic adaptation (Lumetri, Resolve Temp/Tint, Lightroom are CAT-based):
```
M_B = [[ 0.8951, 0.2664,-0.1614],
       [-0.7502, 1.7135, 0.0367],
       [ 0.0389,-0.0685, 1.0296]]
RGB709 -> XYZ (D65) -> LMS = M_B·XYZ -> LMS *= LMS_dstWhite / LMS_srcWhite -> back
```
- Temp slider -> source white xy on the Planckian locus (Kim et al. CCT approximation); Tint -> offset along the isotherm (Duv, ±0.02 typical). Green-magenta Tint is the axis that fixes LED/pink casts.
- Cheap fix without CAT: luma-normalised gains `g = g / dot(g, vec3(.2126,.7152,.0722))`.

## 4. Exposure: what a "real" exposure control is
| Tool | What it does |
|---|---|
| Lightroom/ACR Exposure | EV: multiply scene-linear by 2^EV, then filmic tone curve with highlight shoulder. ±5 EV. |
| Resolve HDR wheels "Exposure"/Global | Stops in scene-linear (colour-space aware); zone wheels (Black/Dark/Shadow/Light/Highlight/Specular) with adjustable falloff. |
| Resolve Offset on log | Constant add in log = exposure. 1 stop = LogC3 0.0744, ACEScct 0.0571 (1/17.52), DaVinci Intermediate 0.0733, Cineon 90 cv/1023 = 0.088. |
| Lumetri Exposure | Gain with soft highlight roll, ±4 |

```
lin' = lin * 2^EV                      // 1 stop = x2, always in scene linear
// zone exposure (Resolve HDR style), z = stops from 18% grey
z = log2(Y_lin / 0.18)
w_zone = smooth bell around zone centre (Shadows -2.5, Highlights +2.5, width ~2 stops)
lin' = lin * 2^(Σ EV_zone * w_zone(z))
```
Then the display transform with a shoulder (no hard clip). The app's 3-band split at line 559 is fine; add falloff control and never clip.

Where 18% grey lands on the waveform:
| Pipeline | 18% grey |
|---|---|
| BT.709 OETF (camera Rec.709) | 40.9% |
| sRGB / gamma 2.2 encode | 46% |
| ACES 2.0 SDR / app aces2 (grey -> 10% display lin, 2.4 gamma) | 38% |
| ARRI LogC3 (EI800) code | 39.1% |

## 5. Skin luma targets (Rec.709 waveform, IRE)
| Complexion | IRE (key side of face) |
|---|---|
| Very light / Caucasian | 65-75 (70 classic) |
| Medium / olive / Asian | 55-65 |
| Dark | 40-55 |
| Very dark | 30-45 (chart chip 40-50) |
| ARRI "one stop over grey" pink band | 52-56 |

Auto exposure: `EV = log2(Ylin_target / Ylin_measured)`. Measure log-average luminance `exp(mean(log(Y+ε)))` (Reinhard key 0.18) for the frame, or weighted skin mean if skin found. Convert IRE target to scene linear by inverting the app's own display transform numerically (bisection on aces2), not a fixed gamma.

## 6. False colour bands (copy one exactly)
ARRI ALEXA (Rec.709, % signal):
| Colour | Range | Meaning |
|---|---|---|
| Purple | 0-2.5 | black clip |
| Blue | 2.5-4 | just above black |
| Green | 38-42 | 18% grey |
| Pink | 52-56 | one stop over grey, light skin |
| Yellow | 97-99 | just below white clip |
| Red | 99-100 | white clip |
Everything else: greyscale luma.

RED (IRE): Purple 0-4, Blue 5, Teal 10-12, Green 41-48, Pink 61-70, Straw 92-93, Yellow 94-95, Orange 96-98, Red 99-100.

Stop-based (EL Zone / SmallHD Spectrum style): colour per stop from 18% grey, -6..+6. Best fit for a scene-linear app: `z = log2(Y_lin/0.18)`, band by round(z*3)/3.

## Sources
- ARRI LogC False Color spec: https://www.arri.com/resource/blob/390448/2d469ae1e98110562fe347cea50a284b/arri-logc-false-color-specification-data.pdf
- RED false colour: https://docs.red.com/955-0196_v1.6/Content/4_Menus/Monitor/False_Color_Video_Mode.htm
- Skin IRE: https://www.dvxuser.com/threads/ire-levels-for-exposing-dark-skin.182060/ , https://cinematography.com/topic/50788-ire-guidlines/ , https://www.reddit.com/r/colorists/comments/1no88a8/what_levels_should_skin_tones_be/ , https://www.eoshd.com/comments/topic/49416-what-are-the-correct-skintone-values-in-ire-for-hlg-acquisition/
- Skin line: https://vinc.ai/blog/glossary/vectorscope-and-the-skin-tone-line
- BT.709 Y'CbCr: ITU-R BT.709-6. Bradford CAT: http://www.brucelindbloom.com/Eqn_ChromAdapt.html
- Log stop sizes: ARRI LogC3 (c=0.247190 × log10 2), ACEScct S-2016-001, DaVinci Intermediate whitepaper (0.07329248).
- Angles/chroma in table 1: computed here from BT.709 formulas above.
