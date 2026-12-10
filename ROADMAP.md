# Grainhouse roadmap

Open tasks live as GitHub Issues (one issue per task, label = area). This file is the overview.
To take a task: assign yourself the issue, work on a branch, open a pull request that says `Closes #<n>`.

## Done (v1.2.0, 9 December 2026)

**Platforms**
- Windows: Resolve node as a Win64 DLL plus a WebView2 editor, Inno Setup installer, built and tested by GitHub Actions (`windows.yml`) and attached to every release
- Mac app is universal (Apple Silicon M1-M5 and Intel, macOS 13+); the node loads on macOS 10.15+

**Auto grade** (measured on the owner's Sony clips, `tools/wbeval`)
- White balance re-estimated with shades-of-grey (p=4): warm/cool casts are corrected now. Error to the camera-balanced frame: median 29.9 to 20.9, worst 126.6 to 58
- Warmth exponential (mired-like), range ±2; tint ±2; small estimates kept at the camera's balance
- Fixed: Auto grade tinted whole frames green to push skin onto the skin line; skin inside 115-131° is left alone
- Camera gamma read from Sony MP4 metadata (S-Log3, S-Cinetone, Rec.709)
- One undo step

**UI**
- Simple mode (default): Auto grade, Warmth, Tint, Brightness, 13 look tiles, the rest under More. Clickable controls 26 to 13
- Pro mode keeps the full 7-step grade
- 16-bit lossless still export (PNG, TIFF), new glass-cube icon
- Website with live project activity: https://dfraancc.github.io/grainhouse/

## In progress

- Log detection for Resolve frames (no file metadata there), calibrated on the owner's clip library
- Clip metadata from Resolve into the editor; real node test in DaVinci Resolve (#4)
- Skin and white balance consistency across a clip (#8)

## Done (v1.1.1, December 2026)

**Colour science**
- One skin metric: hue angle in Rec.709 Y'CbCr against the 123° skin line (`skinHue`), used by probe, Frame readout, overlay and auto tools
- Auto balance + skin: neutral-pixel white balance (skips skin), 5x5 temp/tint search, soft skin-hue rotation. 78 test cases: median skin offset 9.9° to 3.2°, worst cool cast 33.9° to 21.4°
- Skin overlay only on plausible skin (hue, chroma and level gates), band 117-145°
- Auto exposure: faces to ~60 IRE, highlight guard (no test image over 2% clipped)
- Exposure in stops in scene linear, soft highlight roll-off instead of a hard clip; white balance keeps luma
- Skin-aware Match (skin level, balance and hue to the reference), grey fallback

**Film look**
- Grain per film layer in density, sized in µm on the negative, animated, resolution independent
- Halation (R/G/B per Vision3 data, 3 bounces), energy-preserving bloom, vignette
- Film format S35 / S16 / S8, printer points R/G/B
- 12 print stocks on one negative + print model, Vision3 5219/5207/5203 fitted to datasheet gamma x 2383
- LUT library (111 LUTs, CC0/MIT), fast browser with hover preview and favourites, stock A/B tiles
- .cube parser: 1D, shaper + 3D, DOMAIN, INPUT_RANGE

**Tools and UI**
- Resolve-style layout: viewer, scope strip (waveform, parade, vectorscope with skin line, histogram), inspector
- Hover probe in IRE, stops from grey and skin angle; Frame readout (median, clip, crush, skin)
- Curves Y/R/G/B, Hue/Hue, Hue/Sat, Hue/Lum, Lum/Sat, Sat/Sat
- Stills gallery and wipe, wipe against the Match reference
- HSL qualifier with matte view, soft window with on-image handles
- Per-step reset, numeric scrubbing, shortcut sheet (?), bypass and peek, video transport (J/K/L, I/O loop)
- 16-bit PNG/TIFF stills as half float; ASC-CDL export (.cdl/.cc)

**Resolve node (OFX)**
- 65³ LUT hand-off, plus grain, halation, bloom and vignette rendered in the node (also on camera log)
- Lazy frame grab, a hung editor never freezes Resolve, orientation test

**Product**
- Self-test (`./build.sh --test`) and Playwright e2e (`tools/e2e`, 188 checks), skin/exposure harness (`tools/harness`)
- Installer, GitHub Releases, update prompt in the app, anonymous usage count (Cloudflare Worker, `server/`)
- Licence: free to use, source closed

## Open tasks

| Issue | Area | Task | Priority |
|---|---|---|---|
| 1 | team | Split `index.html` (2500+ lines) into modules: engine, colour, film, scopes, UI | high |
| 2 | team | GitHub Actions: `./build.sh --test` + e2e on a macOS runner for every pull request | high |
| 3 | team | Protect `main` (PR + green CI + review), `CONTRIBUTING.md` | high |
| 4 | resolve | Test the node inside DaVinci Resolve on real footage (frame captures, no renders) | high |
| 5 | colour | Cool-cast skin: worst case 21.4° off the line, target under 10° | high |
| 6 | colour | Use Vision face boxes in the app (today only the harness), so skin tools find faces reliably | medium |
| 7 | colour | Match: skin level and grey level conflict on some pairs; skin rotation clamp ±30° | medium |
| 8 | colour | Video: skin correction is set from one frame; check consistency across a clip | medium |
| 9 | app | Test the native app (open/save panels, mouse, menus, Resolve bridge) | medium |
| 10 | resolve | Node speed: UHD 150 ms/frame on CPU, move effects to Metal for real-time | medium |
| 11 | pipeline | 16-bit gaps: LZW/tiled TIFF, interlaced PNG, ICC-tagged files converted (not 8-bit fallback), 16-bit PNG export; 10-bit video | medium |
| 12 | product | Apple Developer ID signing + notarisation, then automatic install (Sparkle) | medium |
| 13 | film | Fuji Eterna stocks (no datasheet data yet) | low |
| 14 | product | Video export, per-shot grades / keyframes | low |
| 15 | product | Wide-gamut and HDR output (P3, Rec.2020, PQ) | low |
| 16 | tools | Window tracking, Color Warper, noise reduction / sharpening | low |
