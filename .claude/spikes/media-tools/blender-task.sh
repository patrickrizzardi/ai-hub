#!/bin/sh
# Runs inside the sandbox, blender folder read-only on PATH. $1 = extra label for the output names.
t() { s=$(date +%s%N); "$@"; r=$?; echo "[t] $(( ($(date +%s%N)-s)/1000000 ))ms exit $r"; }
mkdir -p /out/proj/blender && cd /out/proj/blender || exit 1
cat > render.py <<'PY'
import bpy, sys, platform
argv = sys.argv[sys.argv.index('--') + 1:]
engine, samples, out = argv[0], int(argv[1]), argv[2]
sc = bpy.context.scene
print('blender', bpy.app.version_string, 'python', platform.python_version(), 'engine', engine)
sc.render.engine = engine
if engine == 'CYCLES':
    sc.cycles.device = 'CPU'
    sc.cycles.samples = samples
    sc.cycles.use_denoising = False
else:
    sc.eevee.taa_render_samples = samples
sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = 320, 240, 100
sc.render.image_settings.file_format = 'PNG'
sc.render.filepath = out
bpy.ops.render.render(write_still=True)
print('wrote', out)
PY
echo "-- version"
t blender -b --factory-startup -noaudio --version
echo "-- engines"
blender -b --factory-startup -noaudio -E help 2>&1 | tail -6
echo "-- python"
t blender -b --factory-startup -noaudio --python-expr "import sys, ssl, numpy; print('py', sys.version.split()[0], 'numpy', numpy.__version__)"
echo "-- cycles cpu 320x240, 8 samples, 4 threads"
t blender -b --factory-startup -noaudio -t 4 --python render.py -- CYCLES 8 /out/proj/blender/cycles.png 2>&1 | tail -25
echo "-- eevee (llvmpipe?)"
t blender -b --factory-startup -noaudio -t 4 --python render.py -- BLENDER_EEVEE 8 /out/proj/blender/eevee.png 2>&1 | tail -25
ls -la
echo "-- where blender wrote config"
find "$HOME" -maxdepth 4 -type d 2>/dev/null | head
