#!/bin/bash
# Why does libGL.so.1 drag in Mesa's Gallium + LLVM on the bare hub image? And does Blender's
# Cycles run with libGL but no Mesa driver? (Run: apt metadata only, no install.)
docker run --rm -u 0 ai-hub:latest bash -c '
  apt-get update -qq >/dev/null 2>&1
  for p in libgl1 libglx0 libglx-mesa0 libegl1 libegl-mesa0; do echo "== $p"; apt-cache depends --no-recommends --no-suggests --no-conflicts --no-breaks --no-replaces --no-enhances $p | head -12; done
  echo "== simulate: libgl1 libglx0 only"; apt-get install -s --no-install-recommends libgl1 | awk "/^Inst /{print \$2}" | tr "\n" " "; echo
  echo "== simulate: libgl1 + libglvnd0 + libglx0 + libegl1 (dpkg-only route)"; apt-get install -s --no-install-recommends libglvnd0 libglx0 | awk "/^Inst /{print \$2}" | tr "\n" " "; echo
'
