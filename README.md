<p align="center"><img src="docs/icon.png" width="112" alt="Grainhouse icon"></p>
<h1 align="center">Grainhouse</h1>
<p align="center">Colour grading for macOS and DaVinci Resolve: skin, exposure and film emulation that hold up at 100%.</p>
<p align="center">
<a href="https://github.com/Dfraancc/grainhouse/releases/latest"><img src="https://img.shields.io/github/v/release/Dfraancc/grainhouse?label=download&color=d4a24c" alt="Download"></a>
<img src="https://img.shields.io/badge/macOS-13%2B-555" alt="macOS 13+">
<img src="https://img.shields.io/badge/DaVinci%20Resolve-OFX%20node-555" alt="Resolve OFX node">
</p>

![Grainhouse with the skin tools on a portrait](docs/screenshot.png)

**[Download the installer](https://github.com/Dfraancc/grainhouse/releases/latest)**. Website with live project activity: **[dfraancc.github.io/grainhouse](https://dfraancc.github.io/grainhouse/)**. Free to use, see [LICENSE](LICENSE). Made by Daniel Franc.


A colour-grading app for macOS. It takes log or Rec.709 footage to a finished, film-style Rec.709 grade in 7 steps, and gives the grade back to DaVinci Resolve as a node.

- `index.html`: the whole engine and UI (WebGL2). It works in any WebGL2 browser too.
- `app/main.swift`: the macOS wrapper (WKWebView).
- `ofx/`: the Resolve OpenFX node.

## Install

| What | How |
|---|---|
| Installer for any Mac | `./make_installer.sh` builds `dist/Grainhouse-Installer.pkg`. It installs `Grainhouse.app` to `/Applications` and the Resolve node to `/Library/OFX/Plugins`. The package is unsigned: on other Macs, right-click it > Open. |
| Build only | `./build.sh` builds `Grainhouse.app` and `Grainhouse.ofx.bundle`. `./build.sh --test` also runs the self-tests. |
| Browser | Serve the folder (`python3 -m http.server`) and open `index.html`. Add `?selftest` to run the tests. |

Restart Resolve after installing the node.

## Workflow: 7 steps

Keys `1`-`7` jump to a step. Each step has an on/off switch and a Reset. Changed values show in the accent colour.

| # | Step | What you do |
|---|---|---|
| 1 | Convert | Pick the camera profile: 19 log/gamut profiles (Sony, ARRI, Canon, Panasonic, RED, Blackmagic, DJI, GoPro, HLG) or Rec.709. Set Levels (video limited / full). The ACES tone curve rolls off highlights. |
| 2 | Exposure | Exposure in stops, plus Shadows/Midtones/Highlights by stops from 18% grey. False colour is on while this step is open. |
| 3 | Skin | Warmth, Tint, Auto white balance, and pick-on-image point grades. The skin overlay shows faces as on, off-red or off-green of the 123° skin line. |
| 4 | Match | Load a reference still. Match sets exposure and balance to it. Wipe against it. |
| 5 | Colour | Lift/Gamma/Gain/Offset wheels, Contrast and Pivot, Saturation (overall and by range), and curves: Y, R, G, B, H/H, H/S, H/L, L/S. |
| 6 | Look | Film stock (negative + print), Strength, Film density, Printer points R/G/B. LUT library: 111 bundled LUTs (CC0/MIT, see `luts/CREDITS.md`) or load your own `.cube`, with mix, luma/colour mix, saturation and contrast. |
| 7 | Effects | Grain (Film format: Super 35/16/8, size), Bloom, Halation, Vignette. These are the heaviest, so turn them off for playback. |

## Tools

| Tool | What it does |
|---|---|
| Scopes | Waveform or RGB parade (IRE graticule, 18% line), vectorscope (75% targets, skin line, click to zoom 2×), histogram. Always on (⇧S hides). |
| Hover probe | RGB and luma under the pointer, marked on the waveform and the vectorscope. |
| False colour | Exposure zones, or skin tones (Z toggles). |
| Drag tools | Hold a key and drag on the image: E exposure, T warmth/tint, C contrast, S saturation, D density, W wheels. Press the key again for the next control. |
| Click & grade | Press on a tone in the image and drag. Up/down sets its brightness, sideways its saturation. |
| Pick | Click a colour and drag: sideways for hue, up/down for brightness. Up to 4 point grades. |
| Qualify (Q) | One secondary correction: HSL key (hue, sat, luma ranges with softness) × optional soft circle/ellipse window, then exposure, saturation and hue rotate inside it. Image/Highlight/Matte view. Drag the window on the image: centre moves it, edge points resize it, the inner point or ⌥-drag sets the feather. |
| Compare (B) | Off → split → original. Drag the split line. |
| Stills | "+ Still" (⌘⌥G) stores the current grade's frame. Click a still to wipe against it, double-click to apply its grade, ⌥-click to delete. Thumbnails and grades persist between sessions. |
| Preview quality | Full / Half / Quarter for speed. Exports are always full resolution. |
| Undo | 300 steps. |

## Keyboard

| Key | Action |
|---|---|
| ⌘O | Open image or video |
| ⌘E | Export LUT, 65 point |
| ⌘Z / ⇧⌘Z | Undo / redo |
| Space | Play or pause |
| 1-7 | Go to step |
| B | Compare: split, original |
| ⇧D | Bypass the grade |
| Hold `\` | Peek at the original |
| Z | False colour on or off |
| ⇧S | Show or hide scopes |
| ⇧W | Waveform or parade |
| E / T / C / S / D / W | Drag tools: exposure / warmth-tint / contrast / saturation / density / wheels |
| G | Click and grade |
| U | Pick a colour |
| ⌥-click image | Add that tone to the curve |
| Q | Qualifier panel |
| ⇧H | Qualifier view: image, highlight, matte (panel open) |
| ⌘⌥G | Grab still |
| Esc | Drop the tool, close the qualifier panel |
| ? | Shortcut sheet |

| Values and curves | |
|---|---|
| Drag a number | Scrub; ⇧ fine, ⌘ coarse |
| ↑ ↓ in a number | Step, ⇧ ×10 |
| Scroll on a control | Nudge, ⇧ ×10, ⌥ ×0.1 |
| Double-click | Reset to default |
| ← → ↑ ↓ | Move curve point, ⇧ ×10 |
| ⌫ | Delete curve point |
| Click vectorscope | Zoom 2× |

## Resolve round trip

1. In Resolve's Color page, add the **Grainhouse** node (OpenFX) where the grade should go.
2. In the node, press **Open full editor**. The node saves its input frame and opens Grainhouse.app on it. Resolve waits while the editor is open.
3. Grade, then press **Apply**. The app returns a 65³ LUT and the grade. The node stores both in the Resolve project and applies the LUT.
4. To change the grade, open the editor again: it loads the stored grade.

Limits: the node applies colour only. Grain, halation, bloom and vignette are spatial, so they can't ride in a LUT and stay out of the node. The same goes for a qualifier window (the HSL key alone is kept). Add film effects in Resolve, or export stills from the app.

## Export (Export menu)

| Format | Contents |
|---|---|
| Still image, PNG | Full resolution, full grade with effects, no overlays or split |
| Batch, PNG | The current grade applied to several stills |
| LUT 65 / 33 point, `.cube` | Colour only (no spatial effects, no qualifier window). Input: the chosen camera profile. Output: Rec.709, gamma 2.4 |
| Grade, `.json` | All settings, curves, point grades and LUT reference. Load grade restores it |

There is no video export: grade video in Resolve with the node or an exported LUT.

## Folders

`luts/` bundled LUTs and credits · `ofx/` Resolve node · `app/` macOS wrapper · `tools/` LUT fetcher, e2e tests · `research/` colour-science and UX notes.

## Roadmap

What is done and what is next: [ROADMAP.md](ROADMAP.md). Open tasks are [GitHub Issues](https://github.com/Dfraancc/grainhouse/issues) #1-16 (the numbers match the roadmap table).
