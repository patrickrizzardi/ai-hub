#!/bin/sh
# Runs inside the sandbox. $1 = path of the inkscape program (default: the one on PATH).
# SVG with text -> PNG at a given width, plus a text-to-path export and the actions API.
t() { s=$(date +%s%N); "$@"; r=$?; echo "[t] $(( ($(date +%s%N)-s)/1000000 ))ms exit $r"; }
INK=${1:-inkscape}
mkdir -p /out/proj/ink && cd /out/proj/ink || exit 1
cat > t.svg <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200">
  <rect width="400" height="200" fill="#1d4e89"/>
  <circle cx="330" cy="100" r="60" fill="#f6c244"/>
  <text x="20" y="90" font-family="DejaVu Sans" font-size="40" fill="#ffffff">Hello, hub</text>
  <text x="20" y="150" font-family="Sans" font-size="24" fill="#cfe3ff">generic family: sans</text>
</svg>
SVG
echo "-- version"
t $INK --version
echo "-- export png width 800"
t $INK --export-type=png --export-width=800 --export-filename=out-800.png t.svg 2>&1 | grep -v '^$' | tail -8
echo "-- export with a font that is not installed"
sed 's/DejaVu Sans/Comic Neue/' t.svg > t2.svg
t $INK --export-type=png --export-width=400 --export-filename=out-missing-font.png t2.svg 2>&1 | grep -v '^$' | tail -5
echo "-- config written under HOME?"
find "$HOME/.config/inkscape" -maxdepth 1 2>/dev/null | head -4
ls -la
