#!/bin/sh
# cspell:words magick
# Run by the Dockerfile right after docker/imagemagick-policy.xml is copied into place: fails the
# image build when that policy is not in force, so an image whose `magick` would run an MSL script,
# take a pipe or draw a canvas past the size limit is never built.
#
# Each attack below is one that ONLY the hub's policy stops. Debian's own policy.xml lets an MSL
# script write its file, runs a pipe write, and has no size limit (it blocks `@file` and URLs, so the
# label:@file probe also guards against a policy that was never copied in at all, though it alone
# would pass under Debian's). An attack is blocked when magick exits non-zero and the output it
# asked for does not exist. A control run first proves magick works, so a broken magick cannot read
# as a blocked attack.
set -u
dir=$(mktemp -d) || exit 1
cd "$dir" || exit 1
failed=0

printf '<?xml version="1.0"?>\n<image><read filename="xc:red"/><write filename="msl-wrote.png"/></image>\n' > probe.msl
printf 'probe\n' > probe.txt

magick -size 8x8 xc:red control.png >/dev/null 2>&1 || {
  echo "magick cannot make a plain image, so the policy check proves nothing" >&2
  exit 1
}

blocked() { # the file the attack would write, then the command
  output="$1"
  shift
  rm -f "$output"
  if "$@" >/dev/null 2>&1 || [ -e "$output" ]; then
    echo "ImageMagick policy not in force: this ran: $*" >&2
    failed=1
  fi
}

blocked msl-wrote.png magick msl:probe.msl null:
blocked label.png magick -size 300x40 label:@probe.txt label.png
blocked pipe.png magick xc:red '|cat>pipe.png'
blocked huge.png magick -size 20000x10 xc:red huge.png

rm -rf "$dir"
exit "$failed"
