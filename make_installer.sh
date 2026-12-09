#!/bin/zsh
# Builds dist/Grainhouse-Installer.pkg: Grainhouse.app into /Applications and the Resolve node into /Library/OFX/Plugins.
# The package is unsigned: on other Macs open it with right-click > Open (real distribution needs a Developer ID).
set -euo pipefail
cd "$(dirname "$0")"
./build.sh
R=$(mktemp -d)
mkdir -p "$R/root/Applications" "$R/root/Library/OFX/Plugins" dist
cp -R Grainhouse.app "$R/root/Applications/"
cp -R Grainhouse.ofx.bundle "$R/root/Library/OFX/Plugins/"
# Not relocatable: otherwise Installer may "update" a copy of the app found elsewhere instead of /Applications.
xattr -cr "$R/root" # no ._ AppleDouble files in the payload
pkgbuild --analyze --root "$R/root" "$R/comp.plist" >/dev/null
n=$(grep -c '<key>RootRelativeBundlePath</key>' "$R/comp.plist")
for (( i = 0; i < n; i++ )); do plutil -replace $i.BundleIsRelocatable -bool NO "$R/comp.plist"; done
pkgbuild --root "$R/root" --component-plist "$R/comp.plist" --identifier local.grainhouse.pkg --version "$(cat VERSION)" \
  --install-location / dist/Grainhouse-Installer.pkg
rm -rf "$R"
echo "dist/Grainhouse-Installer.pkg"
