#!/bin/bash
# johnvansickle.com's static ffmpeg for comparison: version, md5-only checksum, size, codecs.
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
cd "$M/dl" || exit 1
curl -sSL -O https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz
curl -sSL -O https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz.md5
ls -l ffmpeg-release-amd64-static.tar.xz
cat ffmpeg-release-amd64-static.tar.xz.md5
md5sum ffmpeg-release-amd64-static.tar.xz
sha256sum ffmpeg-release-amd64-static.tar.xz
mkdir -p "$M/tc/ffmpeg-jvs/7.0.2"
tar -xJf ffmpeg-release-amd64-static.tar.xz --no-same-owner --no-same-permissions --strip-components=1 -C "$M/tc/ffmpeg-jvs/7.0.2"
du -sm "$M/tc/ffmpeg-jvs/7.0.2"; ls -la "$M/tc/ffmpeg-jvs/7.0.2"
docker run --rm -v "$M/tc:/t:ro" ai-hub:latest bash -c '
  /t/ffmpeg-jvs/7.0.2/ffmpeg -version | head -2
  /t/ffmpeg-jvs/7.0.2/ffmpeg -L | sed -n 5,7p
  /t/ffmpeg-jvs/7.0.2/ffmpeg -hide_banner -encoders 2>/dev/null | grep -E " (libx264|libx265|libvpx-vp9|libaom-av1|libsvtav1|libopenh264) "
'
