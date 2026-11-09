#!/bin/sh
# Runs inside the sandbox, the unpacked AppImage's usr/ folder read-only. No AppRun, no FUSE:
# usr/bin/magick has RUNPATH $ORIGIN/../lib, and the config folders come from MAGICK_CONFIGURE_PATH.
t() { s=$(date +%s%N); "$@"; r=$?; echo "[t] $(( ($(date +%s%N)-s)/1000000 ))ms exit $r"; }
IM=/toolchains/imagemagick/7.1.2-35
mkdir -p /out/proj/im && cd /out/proj/im || exit 1
export MAGICK_HOME=$IM/usr
export MAGICK_CONFIGURE_PATH=$IM/usr/etc/ImageMagick-7:$IM/usr/lib/ImageMagick-7.1.2/config-Q16HDRI:$IM/usr/share/ImageMagick-7
echo "-- version"
t magick -version | head -8
echo "-- policy as shipped"
magick -list policy 2>&1 | head -30
echo "-- fonts (DejaVu via fontconfig?)"
magick -list font 2>&1 | grep -E 'Font: DejaVu-Sans$|Font: DejaVu-Sans-Bold$' | head
echo "-- make input, resize, composite, annotate"
t magick -size 400x300 gradient:'#2a6ebb-#f0b030' in.png
t magick -size 120x120 xc:'#cc2233' -fill white -draw 'circle 60,60 60,20' badge.png
t magick in.png -resize 200x out-resize.png
t magick in.png badge.png -gravity southeast -geometry +10+10 -composite out-composite.png
t magick out-composite.png -gravity north -font DejaVu-Sans-Bold -pointsize 36 -fill white -stroke black -strokewidth 1 -annotate +0+20 'Hello, hub' out-annotate.png
t magick identify out-annotate.png
echo "-- SVG through ImageMagick (what happens by default)"
cat > t.svg <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#3a7"/><text x="10" y="55" font-size="24" fill="#fff">svg text</text></svg>
SVG
t magick t.svg svg-default.png
echo "-- a hostile MSVG/URL-shaped input (reads a file outside the project)"
cat > evil.svg <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="300" height="100"><image xlink:href="text:/etc/hostname" width="300" height="100"/></svg>
SVG
t magick evil.svg evil-default.png
t magick 'label:@/etc/hostname' label-default.png
t magick 'msvg:evil.svg' msvg-default.png
t magick 'text:/etc/hostname' text-default.png
ls -la
