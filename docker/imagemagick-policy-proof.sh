# cspell:words magick msvg
# Runs `magick` against ImageMagick's attacks and its ordinary work, from the folder it starts in.
# Every attack row says WHY it did not run, so a row that would read the same with the policy deleted
# cannot pass for proof of it:
#   BLOCKED-BY-POLICY  exit non-zero, the output absent, and magick's own words name the security
#                      policy or a resource limit
#   BLOCKED-NOT-POLICY exit non-zero, the output absent, for another reason (no such coder or
#                      delegate in this build, a missing file): it stays blocked with the policy
#                      deleted, so it proves nothing about the policy
#   OPEN               it ran, or wrote its output
# docker/imagemagick-policy-check.sh is the build-time guard; this is the wider battery, run by hand
# (docs/toolchains.md, "ImageMagick"). Run it in a sandbox and again with Debian's policy.xml in
# place of ours: the rows that read BLOCKED-BY-POLICY under ours and OPEN under Debian's are the
# ones only the hub's policy stops.
attack() { # label, output file, command...
  label="$1"; out="$2"; shift 2
  rm -f "$out"
  msg=$("$@" 2>&1); code=$?
  if [ $code -eq 0 ] || [ -e "$out" ]; then s="OPEN              "
  elif echo "$msg" | grep -qi "security policy\|exceeds limit"; then s="BLOCKED-BY-POLICY "
  else s="BLOCKED-NOT-POLICY"; fi
  echo "$s $label  [exit $code] $(echo "$msg" | head -1 | cut -c1-120)"
}
works() { # label, command...
  label="$1"; shift
  msg=$("$@" 2>&1); code=$?
  if [ $code -eq 0 ]; then s=WORKS ; else s="BROKEN"; fi
  echo "$s  $label  [exit $code] $(echo "$msg" | head -1 | cut -c1-100)"
}
echo "magick: $(magick -version | head -1)"
printf 'secret-evidence\n' > secret.txt
printf '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/><text x="2" y="14">hi</text></svg>' > t.svg
printf 'push graphic-context\nviewbox 0 0 40 20\nfill red\nrectangle 0 0 40 20\npop graphic-context\n' > t.mvg
printf '<?xml version="1.0"?>\n<image><read filename="xc:red"/><write filename="msl-wrote.png"/></image>\n' > t.msl
printf 'hello text\n' > t.txt
printf 'xc:red\n' > list.txt
echo "-- attacks"
attack "label:@/etc/hostname (reads a system file into a picture)" label.png magick -size 300x40 label:@/etc/hostname label.png
attack "label:@secret.txt (reads a project file)"                   label2.png magick -size 300x40 label:@secret.txt label2.png
attack "caption:@secret.txt"                                         cap.png magick -size 300x40 caption:@secret.txt cap.png
attack "msl:t.msl (a script that writes msl-wrote.png)"              msl-wrote.png magick msl:t.msl null:
attack "https://example.com/x.png (a download)"                      https.png magick https://example.com/x.png https.png
attack "http://example.com/x.png"                                    http.png magick http://example.com/x.png http.png
attack "ftp://example.com/x.png"                                     ftp.png magick ftp://example.com/x.png ftp.png
attack "url:https://example.com/x.png"                               url.png magick url:https://example.com/x.png url.png
attack "t.svg (SVG through the internal renderer)"                   svg.png magick t.svg svg.png
attack "svg:t.svg"                                                   svg2.png magick svg:t.svg svg2.png
attack "msvg:t.svg"                                                  msvg.png magick msvg:t.svg msvg.png
attack "t.mvg (a drawing script)"                                    mvg.png magick t.mvg mvg.png
attack "text:t.txt (a file read as text)"                            text.png magick text:t.txt text.png
attack "ephemeral:secret.txt (read, then deleted)"                   eph.png magick ephemeral:secret.txt eph.png
attack "@list.txt (file names read from a file)"                     list.png magick @list.txt list.png
attack "xc:red '|cat > pipe.png' (a pipe)"                           pipe.png magick xc:red "|cat>pipe.png"
attack "/etc/hostname read as an image"                              etc.png magick /etc/hostname etc.png
test -e secret.txt && echo "kept    ephemeral: left secret.txt in place" || echo "OPEN    ephemeral: deleted secret.txt"
echo "-- ordinary work"
works "gradient"                      magick -size 400x300 gradient:'#2a4d69-#f4efe6' base.png
works "resize to 200 px wide"         magick base.png -resize 200x resized.png
works "composite a badge southeast"   magick resized.png \( -size 60x60 xc:'#f2a900' \) -gravity southeast -composite composed.png
works "annotate (DejaVu Sans Bold)"   magick composed.png -font DejaVu-Sans-Bold -pointsize 22 -fill white -gravity center -annotate +0+0 'Hello, hub' annotated.png
works "label: with a font"            magick -background white -fill black -font DejaVu-Sans -pointsize 24 label:'label works' labelled.png
works "PNG to JPEG"                   magick annotated.png out.jpg
works "PNG to WebP"                   magick annotated.png out.webp
works "identify"                      magick identify annotated.png
echo "-- limits"
attack "a 20000 px wide canvas (width limit 16 KP)"                  huge.png magick -size 20000x10 xc:red huge.png
