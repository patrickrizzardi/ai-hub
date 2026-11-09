#!/bin/bash
# Download Inkscape 1.4.4's AppImage from the gallery item the download page names; hash it.
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media/dl
cd "$M" || exit 1
curl -sI -m 30 https://inkscape.org/gallery/item/59506/Inkscape-1.4.4.AppImage | grep -iE '^HTTP|^location|content-length|content-type'
for i in $(seq 1 20); do
  s=$(date +%s)
  if curl -sSL -m 600 -o Inkscape-1.4.4.AppImage https://inkscape.org/gallery/item/59506/Inkscape-1.4.4.AppImage; then
    echo "downloaded in $(( $(date +%s)-s ))s"; break
  fi
  echo "try $i failed"; sleep 5
done
ls -l Inkscape-1.4.4.AppImage
sha256sum Inkscape-1.4.4.AppImage
echo "published: d217fe05c92faaed5c3af46856b6299c98933dc722819cb5bc2ca052c5522166"
curl -sL -m 60 -o Inkscape-1.4.4.AppImage.sig https://media.inkscape.org/media/resources/sigs/Inkscape-dcaf3e7-x86_64.AppImage.sig; ls -l Inkscape-1.4.4.AppImage.sig; file Inkscape-1.4.4.AppImage.sig 2>/dev/null
