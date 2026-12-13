#!/bin/bash
# Render every film (wide and tall) and encode them into video/ for the landing page.
#   tools/films/render-all.sh [name ...]     (default: every film in films.json)
# Needs `vercel dev` on :3000. Output: video/<name>-<wide|tall>.mp4, a poster (.webp,
# first frame) and an end still (-end.webp, last frame) for reduced motion.
set -e
cd "$(dirname "$0")/../.."
NAMES=${@:-$(node -e "console.log(Object.keys(require('./tools/films/films.json').films).join(' '))")}
tools/films/chrome.sh
for n in $NAMES; do
  for s in wide tall; do
    rm -rf tools/films/out/$n-$s
    node tools/films/film.mjs $n $s frames | grep -E "built|frames in|dialog"
    O=tools/films/out/$n-$s
    if [ $s = wide ]; then VF="scale=1600:-2"; else VF="scale=720:-2"; fi
    ffmpeg -loglevel error -y -framerate 30 -i $O/f%04d.jpg -vf $VF -c:v libx264 -preset veryslow -crf 30 -pix_fmt yuv420p -movflags +faststart -an video/$n-$s.mp4
    W=$([ $s = wide ] && echo 1600 || echo 720)
    python3 -I -c "
import sys; from PIL import Image
for src, dst, q in ((sys.argv[1], sys.argv[2], 78), (sys.argv[3], sys.argv[4], 80)):
    im = Image.open(src); w = int(sys.argv[5]); im.resize((w, round(im.height * w / im.width)), Image.LANCZOS).save(dst, quality=q)
" $O/f0000.jpg video/$n-$s.webp $O/f0239.jpg video/$n-$s-end.webp $W
    rm -rf $O  # the frames are big; only the videos and stills are kept
  done
done
pkill -f "remote-debugging-port=9333" || true
rm -rf "${TMPDIR:-/tmp}"/mapsrkool-films-chrome-*
ls -la video
