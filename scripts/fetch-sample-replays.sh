#!/usr/bin/env bash
# Downloads a few public Fortnite replays into fixtures/ for local testing.
# These files are not part of the repo. See README for credits.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p fixtures

fetch() {
  local out="fixtures/$1"
  local url="$2"
  if [ -s "$out" ]; then
    echo "already have $out"
    return
  fi
  echo "downloading $1 ..."
  curl -fsSL --retry 3 -o "$out" "$url"
}

# 100-player duo lobby with 50 bots (Chapter 2 Season 1).
fetch "season11.11.replay" \
  "https://raw.githubusercontent.com/Shiqan/FortniteReplayDecompressor/master/src/ConsoleReader/Replays/season11.11.replay"

# Squads match with a mix of bots and real players (Chapter 2 Season 6).
fetch "chapter2season6_10.replay" \
  "https://raw.githubusercontent.com/Shiqan/FortniteReplayDecompressor/master/src/ConsoleReader/Replays/chapter2season6_10.replay"

# Zero Build squads (Chapter 5 Season 5).
fetch "chapter5season5.replay" \
  "https://raw.githubusercontent.com/Shiqan/FortniteReplayDecompressor/master/src/ConsoleReader/Replays/chapter5season5.replay"

ls -lh fixtures
