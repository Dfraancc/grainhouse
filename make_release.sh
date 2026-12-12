#!/bin/zsh
# Publishes a release on GitHub: tests, builds the installer, tags and uploads it. Installed apps see it on their next update check.
# Usage: ./make_release.sh 1.2.0 "What changed, one line per item"
set -euo pipefail
cd "$(dirname "$0")"
V=${1:?version, e.g. 1.2.0}; NOTES=${2:?release notes}
[[ $V =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || { echo "version must be X.Y.Z"; exit 1; }
[[ -z $(git status --porcelain --untracked-files=no) ]] || { echo "commit your changes first"; exit 1; }
[[ $(printf "%s\n" "$(cat VERSION)" "$V" | sort -V | tail -1) == "$V" ]] || { echo "version must be at least $(cat VERSION)"; exit 1; }
echo "$V" > VERSION
./build.sh --test
node tools/e2e/e2e.mjs | tail -1 | grep -q ' passed$' || { echo "e2e failed"; exit 1; }
./make_installer.sh
cp dist/Grainhouse-Installer.pkg "dist/Grainhouse-$V.pkg"
git add VERSION && git commit -q --no-verify --allow-empty -m "release $V" && git tag "v$V"
git push -q origin main "v$V"
gh release create "v$V" "dist/Grainhouse-$V.pkg" --title "Grainhouse $V" --notes "$NOTES"
echo "released v$V"
