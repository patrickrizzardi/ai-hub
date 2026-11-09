#!/bin/bash
# Unpacks the downloaded tarballs the way the installer does (GNU tar, the same flags, strip 1)
# into a per-tool folder, timing each. Host-side only for the .tar.xz files; the image has no xz.
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
F="--no-same-owner --no-same-permissions --no-overwrite-dir --delay-directory-restore"
t() { s=$(date +%s%N); "$@"; echo "[t] $(( ($(date +%s%N)-s)/1000000 ))ms $1 $2 $3" | cut -c1-110; }
mkdir -p "$M/tc/blender/5.2.3" "$M/tc/ffmpeg-gpl/9.0.2" "$M/tc/ffmpeg-lgpl/9.0.2"
cd "$M/dl" || exit 1
t tar -xJf blender-5.2.3-linux-x64.tar.xz $F --strip-components=1 -C "$M/tc/blender/5.2.3"
t tar -xJf ffmpeg-n9.0.2-48-gd4070a14ce-linux64-gpl-9.0.tar.xz $F --strip-components=1 -C "$M/tc/ffmpeg-gpl/9.0.2"
t tar -xJf ffmpeg-n9.0.2-48-gd4070a14ce-linux64-lgpl-9.0.tar.xz $F --strip-components=1 -C "$M/tc/ffmpeg-lgpl/9.0.2"
du -sm "$M"/tc/*/*
echo "files: $(find "$M/tc" -type f | wc -l) symlinks: $(find "$M/tc" -type l | wc -l)"
ls "$M/tc/blender/5.2.3" "$M/tc/ffmpeg-gpl/9.0.2"
tar -tJf blender-5.2.3-linux-x64.tar.xz | head -3
