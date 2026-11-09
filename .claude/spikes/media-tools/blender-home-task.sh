#!/bin/sh
# Does Blender need a writable HOME? Run the Cycles render with HOME read-only and HOME missing.
t() { s=$(date +%s%N); "$@"; r=$?; echo "[t] $(( ($(date +%s%N)-s)/1000000 ))ms exit $r"; }
cd /out/proj/blender || exit 1
echo "-- HOME read-only (the toolchain folder)"
HOME=/toolchains/blender/5.2.3 t blender -b -noaudio -t 4 --python render.py -- CYCLES 8 /out/proj/blender/ro-home.png 2>&1 | grep -vE '^(Blender|$)' | tail -8
echo "-- HOME missing"
HOME=/nonexistent t blender -b -noaudio -t 4 --python render.py -- CYCLES 8 /out/proj/blender/no-home.png 2>&1 | grep -vE '^(Blender|$)' | tail -8
echo "-- no --factory-startup, default scratch HOME: where does it write?"
t blender -b -noaudio -t 4 --python render.py -- CYCLES 8 /out/proj/blender/default.png 2>&1 | grep -vE '^(Blender|$)' | tail -5
find "$HOME/.config" -maxdepth 3 2>/dev/null | head
ls -la /out/proj/blender/*.png
echo "-- blend file round trip (save, then open and render a .blend)"
blender -b --factory-startup -noaudio --python-expr "import bpy; s=bpy.context.scene; s.render.resolution_x=320; s.render.resolution_y=240; s.render.resolution_percentage=100; s.cycles.samples=8; s.cycles.device='CPU'; bpy.ops.wm.save_as_mainfile(filepath='/out/proj/blender/scene.blend')" 2>&1 | grep -iE 'saved|error'
t blender -b -noaudio /out/proj/blender/scene.blend -E CYCLES -t 4 -o /out/proj/blender/blend-render- -F PNG -x 1 -f 1 2>&1 | grep -iE 'saved|error|fra' | head -5
