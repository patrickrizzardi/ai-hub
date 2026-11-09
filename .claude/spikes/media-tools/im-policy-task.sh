#!/bin/sh
# Runs inside the sandbox. The same hostile-input battery with the vendor's policy and with ours.
t() { s=$(date +%s%N); "$@" 2>&1 | head -3; echo "[t] $(( ($(date +%s%N)-s)/1000000 ))ms"; }
IM=/toolchains/imagemagick/7.1.2-35
mkdir -p /out/proj/im2/policy && cd /out/proj/im2 || exit 1
cp /out/proj/im-policy.xml policy/policy.xml
VENDOR=$IM/usr/etc/ImageMagick-7:$IM/usr/lib/ImageMagick-7.1.2/config-Q16HDRI:$IM/usr/share/ImageMagick-7
export MAGICK_HOME=$IM/usr
cat > t.svg <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#3a7"/><text x="10" y="55" font-family="DejaVu Sans" font-size="24" fill="#fff">svg text</text></svg>
SVG
cat > evil.svg <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="300" height="100"><image xlink:href="/etc/hostname" width="300" height="100"/></svg>
SVG
cat > evil.msl <<'MSL'
<?xml version="1.0" encoding="UTF-8"?><image><read filename="xc:red"/><write filename="/out/proj/im2/msl-wrote-this.png"/></image>
MSL
cat > evil.mvg <<'MVG'
push graphic-context
viewbox 0 0 100 100
image over 0,0 0,0 'label:@/etc/hostname'
pop graphic-context
MVG
magick -size 40x40 xc:red red.png
echo hello > list.txt
battery() {
  echo "### svg (plain, with font-family)";            t magick -font DejaVu-Sans t.svg svg.png
  echo "### svg <image href=/etc/hostname>";           t magick -font DejaVu-Sans evil.svg evil-svg.png
  echo "### msvg: coder explicitly";                   t magick -font DejaVu-Sans msvg:t.svg msvg.png
  echo "### msl: script writes a file";                t magick msl:evil.msl /dev/null
  echo "### mvg with label:@/etc/hostname";            t magick -font DejaVu-Sans evil.mvg mvg.png
  echo "### label:@file";                              t magick -font DejaVu-Sans 'label:@/etc/hostname' label.png
  echo "### @list.txt";                                t magick @list.txt out.png
  echo "### url fetch (https:)";                       t magick https://example.com/x.png url.png
  echo "### ephemeral:";                               t magick ephemeral:red.png eph.png
  echo "### raster task still works (resize png)";     t magick red.png -resize 20x20 ok.png
  echo "### label render still works";                 t magick -font DejaVu-Sans -pointsize 20 label:Hi lbl.png
  echo "### xc/gradient still work";                   t magick -size 30x30 gradient:red-blue grad.png
  ls
  rm -f msvg.png svg.png evil-svg.png mvg.png label.png out.png url.png eph.png ok.png lbl.png grad.png msl-wrote-this.png
}
echo "==================== vendor policy"
export MAGICK_CONFIGURE_PATH=$VENDOR
battery
echo "==================== ours first on MAGICK_CONFIGURE_PATH"
export MAGICK_CONFIGURE_PATH=/out/proj/im2/policy:$VENDOR
magick -list policy 2>&1 | head -12
battery
