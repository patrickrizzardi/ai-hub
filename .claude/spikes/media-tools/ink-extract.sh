#!/bin/bash
# Inkscape AppImage: unsquashfs at the computed offset (host, nothing executed), then
# --appimage-extract inside a one-off container as user bun (executes the AppImage), timed.
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
D=/home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike/.claude/spikes/media-tools
A="$M/dl/Inkscape-1.4.4.AppImage"
python3 -I "$D/appimage-offset.py" "$A"
OFF=$(python3 -I "$D/appimage-offset.py" "$A" | cut -d' ' -f1)
mkdir -p "$M/tc/inkscape"
s=$(date +%s%N)
unsquashfs -q -o "$OFF" -d "$M/tc/inkscape/1.4.4" "$A"
echo "[t] unsquashfs -o $OFF: $(( ($(date +%s%N)-s)/1000000 ))ms"
du -sm "$M/tc/inkscape/1.4.4"; find "$M/tc/inkscape/1.4.4" -type f | wc -l; find "$M/tc/inkscape/1.4.4" -type l | wc -l
mkdir -p "$M/tc/inkscape-run"; chmod 777 "$M/tc/inkscape-run"
cp "$A" "$M/tc/inkscape-run/ink.AppImage"; chmod 755 "$M/tc/inkscape-run/ink.AppImage"
docker run --rm -v "$M/tc/inkscape-run:/out" -w /out ai-hub:latest sh -c '
  s=$(date +%s%N)
  ./ink.AppImage --appimage-extract >/tmp/extract.log 2>&1; echo "exit $?"
  echo "[t] --appimage-extract $(( ($(date +%s%N)-s)/1000000 ))ms"; tail -2 /tmp/extract.log; du -sm squashfs-root
'
diff -rq "$M/tc/inkscape-run/squashfs-root" "$M/tc/inkscape/1.4.4" && echo IDENTICAL
ls "$M/tc/inkscape/1.4.4" "$M/tc/inkscape/1.4.4/usr" "$M/tc/inkscape/1.4.4/usr/bin"
head -c 3000 "$M/tc/inkscape/1.4.4/AppRun" | head -60
