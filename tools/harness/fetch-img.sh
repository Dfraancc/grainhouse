#!/usr/bin/env bash
# Fetches the 15 Unsplash test photos into tools/harness/img/ (not committed: Unsplash License, not CC0). Skips files already there.
# Names are u<photo-id>.jpg; the URL is https://images.unsplash.com/photo-<photo-id>?w=640&q=90
set -euo pipefail
cd "$(dirname "$0")"; mkdir -p img
IDS="1438761681033-6461ffad8d80 1488426862026-3ee34a7d66df 1494790108377-be9c29b29330 1500648767791-00dcc994a43e 1504593811423-6dd665756598
1506277886164-e25aa3f4ef7f 1507003211169-0a1dd7228f2d 1517841905240-472988babdf9 1522075469751-3a6694fb2f61 1529626455594-4ff0802cfb7e
1531123897727-8f129e1688ce 1531427186611-ecfd6d936c79 1534528741775-53994a69daeb 1539571696357-5a69c17a67c6 1544005313-94ddf0286df2"
for id in $IDS; do
  f="img/u$id.jpg"; [[ -s $f ]] && continue
  curl -fsSL --retry 3 --retry-delay 2 -o "$f.part" "https://images.unsplash.com/photo-$id?w=640&q=90" && mv "$f.part" "$f"
  echo "fetched $f"
done
