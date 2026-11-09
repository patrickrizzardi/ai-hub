#!/bin/bash
# What policy.xml does Debian 13's ImageMagick ship? (download the package, unpack, read; nothing installed)
docker run --rm -u 0 ai-hub:latest bash -c '
  apt-get update -qq >/dev/null 2>&1
  cd /tmp && apt-get download imagemagick-7-common >/dev/null 2>&1 && dpkg -x imagemagick-7-common_*.deb x
  grep -E "^\s*<policy" $(find x -name policy.xml | head -1) | head -30
  echo "-- Debian build delegates:"; apt-cache depends --no-recommends imagemagick-7.q16 | grep -E "Depends" | head -30 | tr "\n" " "
'
