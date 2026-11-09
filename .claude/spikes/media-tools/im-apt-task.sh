#!/bin/sh
# Runs inside the sandbox on the image with Debian's imagemagick (no env, its own policy.xml).
t() { s=$(date +%s%N); "$@" 2>&1 | head -3; echo "[t] $(( ($(date +%s%N)-s)/1000000 ))ms"; }
mkdir -p /out/proj/im3 && cd /out/proj/im3 || exit 1
magick -version | head -1
magick -list policy 2>&1 | grep -E 'Policy: (Coder|Path|Delegate|Filter)' -A2 | head -30
cat > t.svg <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#3a7"/><text x="10" y="55" font-family="DejaVu Sans" font-size="24" fill="#fff">svg text</text></svg>
SVG
cat > evil.svg <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="300" height="100"><image xlink:href="/etc/hostname" width="300" height="100"/></svg>
SVG
cat > evil.msl <<'MSL'
<?xml version="1.0" encoding="UTF-8"?><image><read filename="xc:red"/><write filename="/out/proj/im3/msl-wrote-this.png"/></image>
MSL
magick -size 40x40 xc:red red.png
echo "### svg";                       t magick -font DejaVu-Sans t.svg svg.png
echo "### svg <image href=/etc/hostname>"; t magick -font DejaVu-Sans evil.svg evil-svg.png
echo "### msl: script writes a file"; t magick msl:evil.msl /dev/null
echo "### label:@file";               t magick -font DejaVu-Sans 'label:@/etc/hostname' label.png
echo "### url fetch (https:)";        t magick https://example.com/x.png url.png
echo "### resize / composite / annotate"
t magick -size 400x300 gradient:'#2a6ebb-#f0b030' in.png
t magick in.png -resize 200x out-resize.png
t magick in.png red.png -gravity southeast -composite out-composite.png
t magick out-composite.png -gravity north -font DejaVu-Sans-Bold -pointsize 36 -fill white -annotate +0+20 'Hello, hub' out-annotate.png
ls
