#!/bin/sh
# runs inside the sandbox; $1 = gpl|lgpl
t() { s=$(date +%s%N); "$@"; r=$?; echo "[t] $(( ($(date +%s%N)-s)/1000000 ))ms exit $r"; }
V=$1
mkdir -p "$V" && cd "$V" || exit 1
ffmpeg -hide_banner -version | head -1
echo "-- codecs"
ffmpeg -hide_banner -encoders 2>/dev/null | grep -E ' (libx264|libx265|libvpx|libvpx-vp9|libaom-av1|libsvtav1|libopenh264|libopus|libmp3lame|aac|libwebp|libjxl) ' 
ffmpeg -hide_banner -decoders 2>/dev/null | wc -l
echo "-- generate 3s testsrc clip (mpeg4 lavfi source)"
t ffmpeg -hide_banner -loglevel error -y -f lavfi -i testsrc=duration=3:size=640x360:rate=24 -f lavfi -i sine=frequency=440:duration=3 -c:v mpeg4 -c:a aac src.mp4
echo "-- transcode to H.264"
if ffmpeg -hide_banner -encoders 2>/dev/null | grep -q ' libx264 '; then
  t ffmpeg -hide_banner -loglevel error -y -i src.mp4 -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -c:a aac -movflags +faststart out-h264.mp4
else
  t ffmpeg -hide_banner -loglevel error -y -i src.mp4 -c:v libopenh264 -b:v 1M -pix_fmt yuv420p -c:a aac -movflags +faststart out-h264.mp4
fi
echo "-- frame grab"
t ffmpeg -hide_banner -loglevel error -y -ss 1.5 -i out-h264.mp4 -frames:v 1 frame.png
echo "-- vp9 + av1 + webp"
t ffmpeg -hide_banner -loglevel error -y -i src.mp4 -t 1 -c:v libvpx-vp9 -b:v 0 -crf 40 -deadline realtime -cpu-used 8 -an out-vp9.webm
t ffmpeg -hide_banner -loglevel error -y -i src.mp4 -t 1 -svtav1-params progress=0 -c:v libsvtav1 -preset 10 -crf 40 -an out-av1.mp4
ls -la
ffprobe -hide_banner -v error -show_entries stream=codec_name,width,height,duration -of compact out-h264.mp4
for f in out-vp9.webm out-av1.mp4; do ffprobe -hide_banner -v error -show_entries stream=codec_name -of compact $f; done
