#!/bin/bash
# Start (or restart) the headless Chrome the film scripts drive, on port 9333.
pkill -f "remote-debugging-port=9333" 2>/dev/null; sleep 1
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --remote-debugging-port=9333 \
  --user-data-dir="${TMPDIR:-/tmp}/mapsrkool-films-chrome-$RANDOM" --js-flags=--max-old-space-size=8192 \
  --enable-gpu-rasterization --ignore-gpu-blocklist about:blank >/dev/null 2>&1 &
for i in $(seq 1 30); do curl -s http://127.0.0.1:9333/json >/dev/null && exit 0; sleep 0.5; done
echo "Chrome did not start"; exit 1
