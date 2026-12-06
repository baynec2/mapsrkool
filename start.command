#!/bin/bash
# Double-click (macOS) or run ./start.command to open LaserMaps in your browser.
cd "$(dirname "$0")"
PORT=8765
( sleep 1; open "http://localhost:$PORT/" 2>/dev/null || xdg-open "http://localhost:$PORT/" ) &
echo "LaserMaps running at http://localhost:$PORT  (press Ctrl+C to stop)"
python3 -m http.server $PORT
