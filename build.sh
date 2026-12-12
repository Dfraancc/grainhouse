#!/bin/zsh
# Builds Grainhouse.app and the DaVinci Resolve node Grainhouse.ofx.bundle. Run: ./build.sh   (add --test to run the self-tests)
# Installer for other Macs: ./make_installer.sh
set -euo pipefail
cd "$(dirname "$0")"
APP=Grainhouse.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
# Universal: Apple Silicon (M1-M5) and Intel Macs, macOS 13+ (older targets need swiftCompatibility56, missing for x86_64)
T=$(mktemp -d)
for A in arm64 x86_64; do swiftc -O -target $A-apple-macos13 -o "$T/gh-$A" app/main.swift -framework AppKit -framework WebKit; done
lipo -create "$T/gh-arm64" "$T/gh-x86_64" -output "$APP/Contents/MacOS/Grainhouse"; rm -rf "$T"
cp index.html "$APP/Contents/Resources/index.html"
cp -R luts "$APP/Contents/Resources/luts" # LUT library, see luts/CREDITS.md
if [[ ! -f app/AppIcon.icns ]]; then # draw the icon once
  T=$(mktemp -d); swift app/makeicon.swift "$T/icon.png"; mkdir "$T/AppIcon.iconset"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$T/icon.png" --out "$T/AppIcon.iconset/icon_${s}x${s}.png" >/dev/null
    sips -z $((s*2)) $((s*2)) "$T/icon.png" --out "$T/AppIcon.iconset/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$T/AppIcon.iconset" -o app/AppIcon.icns; rm -rf "$T"
fi
cp app/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Grainhouse</string>
  <key>CFBundleDisplayName</key><string>Grainhouse</string>
  <key>CFBundleIdentifier</key><string>local.grainhouse.app</string>
  <key>CFBundleExecutable</key><string>Grainhouse</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>
PLIST
V=$(cat VERSION) # release version, see make_release.sh
plutil -replace CFBundleShortVersionString -string "$V" "$APP/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$V" "$APP/Contents/Info.plist"
C=$(git rev-parse --short HEAD 2>/dev/null || true); if [[ -n "$C" ]] && ! git diff --quiet HEAD 2>/dev/null; then C="$C-dirty"; fi # build commit for the window title; none without git
[[ -n "$C" ]] && plutil -insert GHCommit -string "$C" "$APP/Contents/Info.plist"
plutil -insert GHTelemetryURL -string "${GH_TELEMETRY_URL-https://grainhouse-usage.c881951.workers.dev}" "$APP/Contents/Info.plist" # usage-count Worker (server/); GH_TELEMETRY_URL= builds with it off
codesign --force --sign - "$APP" >/dev/null 2>&1 || true
echo "built $APP"

# OFX node for Resolve (OpenFX SDK in ofx/openfx, BSD-3). Universal so it loads in any Resolve build.
OFX=Grainhouse.ofx.bundle
rm -rf "$OFX"; mkdir -p "$OFX/Contents/MacOS"
CXX=(clang++ -std=c++17 -O3 -fno-math-errno -arch arm64 -arch x86_64 -mmacosx-version-min=10.15 -Iofx -Iofx/openfx/include -Iofx/openfx/Support/include)
METAL=(-DGH_METAL -fobjc-arc ofx/ghmetal.mm -framework Metal -framework Foundation) # GPU render on Resolve's Metal buffers (ofx/ghmetal.mm); the Win64 CMake build has none
"${CXX[@]}" "${METAL[@]}" -fvisibility=hidden -bundle ofx/grainhouse_ofx.cpp ofx/openfx/Support/Library/*.cpp -lz -o "$OFX/Contents/MacOS/Grainhouse.ofx"
cat > "$OFX/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Grainhouse.ofx</string>
  <key>CFBundleIdentifier</key><string>local.grainhouse.ofx</string>
  <key>CFBundlePackageType</key><string>BNDL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
</dict></plist>
PLIST
plutil -replace CFBundleShortVersionString -string "$V" "$OFX/Contents/Info.plist"
codesign --force --sign - "$OFX" >/dev/null 2>&1 || true
nm -gU "$OFX/Contents/MacOS/Grainhouse.ofx" | grep -q _OfxGetPlugin || { echo "OFX entry point missing"; exit 1; }
echo "built $OFX"
if [[ "${1:-}" == "--test" ]]; then
  "$APP/Contents/MacOS/Grainhouse" --selftest
  # Resolve hand-off without Resolve: fake node files in, app grades and applies, node code decodes the result.
  # Run it for Rec.709 data (0) and S-Log3 (2): the second exercises the camera decode table the node uses for halation and bloom.
  B=$(mktemp -d); "${CXX[@]}" "${METAL[@]}" ofx/test_core.cpp -lz -o "$B/test_core"
  for IN in 0 2; do
    T=$(mktemp -d)
    "$B/test_core" make "$T" $IN
    perl -e 'alarm 120; exec @ARGV' "$APP/Contents/MacOS/Grainhouse" --resolve "$T" --autoapply >/dev/null
    "$B/test_core" check "$T"; rm -rf "$T"
  done
  rm -rf "$B"
fi
# Update the installed app in place when it is yours to write (once: sudo chown -R "$USER" /Applications/Grainhouse.app);
# otherwise ./make_installer.sh. The Resolve node only needs the installer when ofx/ changes.
I=/Applications/Grainhouse.app
if [[ -w "$I" && -w "$I/Contents/Resources" ]]; then rsync -a --delete "$APP/" "$I/" && echo "updated $I"; fi
