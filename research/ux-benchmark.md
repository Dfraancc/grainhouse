# What makes grading UIs feel pro (for 67)

## Layout benchmarks
| App | Layout | Lesson |
|---|---|---|
| Resolve Color page | Viewer top centre, node graph top right, gallery top left, timeline strip mid, tool palettes bottom (wheels, curves, qualifier, windows), scopes in a floating/docked panel or second monitor | Image biggest; controls in a fixed bottom band; scopes always live |
| Baselight | Layer stack (left), viewer, "Cursor"/probe readouts, everything numeric; heavy use of a control surface | Every value typed or scrubbed; stack shows order of operations |
| Lightroom Develop | Image centre, single right column of collapsible panels top to bottom in processing order (Basic -> Tone curve -> HSL -> Detail -> Effects), histogram pinned top right | Order of panels = order of operations; histogram always visible |
| Dehancer OFX panel | One vertical list of modules (Film, Print, Halation, Bloom, Grain, Breath, Gate Weave, Vignette), each with a power checkbox and Amount first | Each module: on/off + 1 main knob + collapsed "advanced" |
| Colourlab AI | Thumbnails of shots, reference/target side by side, one "Match" action, then fine sliders | Matching is shot-to-shot, visual, reversible |

Grainhouse already has: step-by-step left-to-right flow, per-step bypass, HUD drag tools (E/T/C/S/D/W), wheels, curves, scopes, compare/split, undo. The gap is polish and the standard gestures below.

## Top 10 patterns to copy
| # | Pattern | Where seen | Spec |
|---|---|---|---|
| 1 | **Scopes always on, never covered** | Resolve, Lightroom histogram | Waveform/parade + vectorscope visible on every step, including Exposure and Skin (that's where they matter most). Overlays draw on the viewer, not instead of scopes. Graticule in IRE (0,10..100) with a labelled 18% grey line and skin line on the vectorscope. |
| 2 | **Hover probe readout** | Baselight cursors, Nuke viewer, Resolve qualifier picker | Under the pointer show: R G B (0-1023 or 0-1), IRE, **stops from 18% grey**, vectorscope angle and "skin: on line / +12° too red". Also draw a dot on the vectorscope and a line on the waveform at the probed pixel. |
| 3 | **Scrubby numeric fields** | Resolve (drag on number), Lightroom, Baselight | Every value is a number you can: drag horizontally (Shift = fine x0.1, Cmd = coarse x10), click to type, scroll wheel, Up/Down arrows. Double-click label or value = reset to default. Grainhouse has some of this; make it uniform on every control including wheels' numeric RGB. |
| 4 | **Bypass and compare in one key** | Resolve Shift+D (bypass all grades), Cmd+D (disable current node), Lightroom `\` (before/after), `Y` side-by-side | `\` or Shift+D = whole grade on/off; Cmd+D = current step on/off; hold-to-peek (keydown shows original, keyup returns). Clear label in the viewer corner "BYPASS". |
| 5 | **Wipe against reference** | Resolve gallery wipe (Cmd+W), Colourlab | Split/wipe between current grade and a stored still or a reference shot, draggable, horizontal/vertical/diagonal. Scopes can show the reference side by side. Grainhouse Match uses side-by-side <img>; add a real wipe. |
| 6 | **Highlight / matte preview for any isolation** | Resolve Shift+H highlight mode, Lightroom Alt-drag clipping masks | While dragging a qualifier, skin or Pick control, show what is selected (others grey or black). Alt-drag on Exposure/Highlights shows clipping (Lightroom pattern). |
| 7 | **Processing order visible** | Lightroom panel order, Baselight stack, Dehancer module list | Steps listed top-to-bottom or left-to-right in the exact shader order, each with power toggle, a dot when modified, and a per-step reset. Modified values shown in a different colour (Resolve shows changed parameters). |
| 8 | **Dense, quiet chrome** | Resolve, Baselight | Dark neutral grey UI (~#1e1e1e to #2a2a2a, never coloured backgrounds; colour in the UI biases the eye). 11-12 px labels, tabular numbers, no emoji, no gradients/glows. Accent colour only for active state. Viewer surround mid-grey or black, no bright borders (ISO 12646 / grading suite practice: neutral surround). |
| 9 | **Keyboard-first** | Resolve, Baselight | Shortcuts visible in tooltips ("Exposure (E)") and a cheat sheet on `?`. Minimum set below. |
| 10 | **Stills / versions** | Resolve gallery (grab still Cmd+Opt+G), Lightroom snapshots/virtual copies | Grab still of current grade, list of grade versions A/B/C, one click to apply or wipe against. Cheap: store grade JSON + thumbnail. |

## Shortcut set (Resolve-compatible where it exists)
| Action | Resolve | Suggested in Grainhouse |
|---|---|---|
| Bypass all grading | Shift+D | Shift+D and `\` |
| Disable current node/step | Cmd+D | Cmd+D |
| Highlight (matte) view | Shift+H | Shift+H |
| Wipe toggle | Cmd+W | Cmd+W |
| Grab still | Cmd+Opt+G | Cmd+Opt+G |
| Play / stop | Space | Space (has) |
| Shuttle | J/K/L | J/K/L |
| Previous/next frame | Left/Right | Left/Right |
| Reset current | (Cmd+Home resets grade) | Double-click control; Cmd+Backspace step reset |
| Undo/redo | Cmd+Z / Cmd+Shift+Z | has |
| Fullscreen viewer | Shift+F (Resolve enhanced viewer) | Shift+F |
Avoid grabbing single letters that a colourist expects for transport (J/K/L) for tools. Current E/T/C/S/D/W HUD tools are fine since they don't clash.

## Scopes spec (what pros expect)
- Waveform: luma, RGB parade, RGB overlay. Vertical scale IRE 0-100 with 10-unit lines, optional 10-bit code values. Brightness/gain control.
- Vectorscope: 75%/100% colour targets boxes (R, Mg, B, Cy, G, Yl), skin line at 123°, zoom 2x (skin lives near centre).
- Histogram: RGB overlay; clipping counts at both ends.
- Optional CIE 1931 xy with Rec.709 triangle (gamut check).
- Placement: right side or bottom-right, at least 2 visible at once; never behind a modal.

## Feel details (small, high impact)
- Sliders: centre detent for bipolar controls (snap within ±1% of 0), tick at default.
- Wheels: drag anywhere on the wheel = relative move (not jump to click point), Shift = fine, double-click = reset; master ring below as scrubby value.
- Curves: points snap off when dragged outside, show input/output numbers of the active point, Alt+click on image adds a point at that pixel's value (has).
- Instant feedback: every drag updates the viewer at full frame rate; heavy effects (grain/halation) can drop to half res while dragging, restore on release.
- Status text says what happened in numbers ("Exposure +0.7 EV, skin 96° -> 121°"), not prose.

## Sources
- Resolve shortcuts: https://fstoppers.com/video-editing/15-keyboard-shortcuts-speed-your-color-grading-process-davinci-resolve-666263 , https://www.logickeyboard.com/shortcut/RES142017.html , DaVinci Resolve Reference Manual (Color page chapters).
- Lightroom shortcuts (`\`, Y, J clipping, Alt-drag masks): https://helpx.adobe.com/lightroom-classic/help/keyboard-shortcuts.html
- Dehancer module list: https://www.dehancer.com/ (OFX plugin docs)
- Viewing surround: ISO 12646 (neutral grey surround), SMPTE ST 2080-1 (reference viewing).
- Unverified: exact Resolve key for every row may differ by version/keyboard layout; check Resolve > Keyboard Customization.
