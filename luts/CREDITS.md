# Bundled LUT library

111 LUTs in 9 categories, downloaded by `tools/fetch_luts.py`. The list with each file's source and licence is in `index.json`.

All LUTs expect display-referred Rec.709 / sRGB input. In Grainhouse they run after the camera transform and the film curve.

## Sources

- **EditorHub** (`eh-*` files): EditorHub Originals and Movie looks from https://editor-hub.com/assets/luts. Released as CC0 1.0, so they need no attribution.
- **FreshLUTs community picks** (`fresh-*` files): authors on https://freshluts.com, rehosted by EditorHub as CC0.
- **Film-Luts** (all other files): G'MIC film emulations from https://github.com/YahiaAngelo/Film-Luts under the MIT licence (`LICENSE-Film-Luts.txt`).
  - The maintainer states that they do not claim ownership of the LUTs themselves.
  - The LUTs come from the G'MIC project (https://gmic.eu).
  - Most are 13³ lattices.

Film stock names are trademarks of their owners and are used here only to describe the look.
