"""Dijalankan oleh worker:  blender -b --factory-startup --python-exit-code 1 -P runner.py -- <job.json> <scene.py> <out_dir> [--check]

Untuk tiap scene: kosongkan Blender, atur render (Eevee, ukuran, 30 fps), panggil SCENES[i](S, ctx) dari scene.py,
lalu render frame 0..durasi-1 ke <out_dir>/s<i>/0000.jpg ... Dengan --check hanya membangun scene (tanpa render),
untuk menangkap error kode dengan cepat.
"""
import json
import os
import sys
import time
import traceback

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import studio_kit as S  # noqa: E402

argv = sys.argv[sys.argv.index("--") + 1:]
job_path, code_path, out_dir = argv[0], argv[1], argv[2]
check_only = "--check" in argv
only = next((int(a.split("=")[1]) for a in argv if a.startswith("--scene=")), None)
scale_pct = int(os.environ.get("STUDIO_RES_PERCENT", "100"))
max_frames = int(os.environ.get("STUDIO_MAX_FRAMES", "0"))
samples = int(os.environ.get("STUDIO_SAMPLES", "16"))
raytrace = os.environ.get("STUDIO_RAYTRACE", "0") == "1"  # pantulan raytracing Eevee: lebih bagus, ~2x lebih lambat

with open(job_path, encoding="utf-8") as f:
    job = json.load(f)
S.HOST_ID = job.get("maskot") or "robo"
code = open(code_path, encoding="utf-8").read()
ns = {"__name__": "scene"}
exec(compile(code, "scene.py", "exec"), ns)
SCENES = ns.get("SCENES")
if not isinstance(SCENES, (list, tuple)) or len(SCENES) != len(job["scenes"]):
    raise SystemExit(f"scene.py harus mendefinisikan SCENES dengan {len(job['scenes'])} fungsi, ditemukan {len(SCENES or [])}.")


def setup(duration):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    if os.environ.get("STUDIO_ENGINE") == "CYCLES":  # untuk tes di mesin tanpa GPU
        sc.render.engine = "CYCLES"
        sc.cycles.samples = samples
        sc.cycles.use_denoising = False
    for eng in () if sc.render.engine == "CYCLES" else ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
        try:
            sc.render.engine = eng
            break
        except TypeError:
            continue
    ee = sc.eevee
    for attr, val in (("taa_render_samples", samples), ("use_gtao", True), ("use_bloom", True), ("use_ssr", True),
                      ("use_shadows", True), ("use_raytracing", raytrace)):
        if hasattr(ee, attr):
            try:
                setattr(ee, attr, val)
            except Exception:
                pass
    sc.render.resolution_x = job["width"]
    sc.render.resolution_y = job["height"]
    sc.render.resolution_percentage = scale_pct
    sc.render.fps = job["fps"]
    sc.frame_start = 0
    sc.frame_end = duration - 1
    sc.render.image_settings.file_format = "JPEG"
    sc.render.image_settings.quality = 92
    sc.render.use_motion_blur = False
    try:
        # Standard = warna kartun cerah & pekat (AgX membuat warna pudar); eksposur sedikit turun agar tidak silau.
        vt = os.environ.get("STUDIO_VIEW", "Standard")
        sc.view_settings.view_transform = vt
        if vt == "AgX":
            sc.view_settings.look = "AgX - Punchy"
        sc.view_settings.exposure = float(os.environ.get("STUDIO_EXPOSURE", "-0.6" if vt == "Standard" else "0"))
    except Exception:
        pass
    sc.world = bpy.data.worlds.new("World")
    S.world_color((0.05, 0.05, 0.07))
    return sc


class SceneError(Exception):
    pass


def build(i, s):
    dur = s["durationInFrames"]
    print(f"STUDIO_STAGE {i + 1}", flush=True)  # worker memakai ini untuk tahu scene mana yang macet
    sc = setup(dur)
    ctx = {"index": i, "duration": dur, "fps": job["fps"], "width": job["width"], "height": job["height"],
           "words": s.get("words") or [], "narasi": s.get("narasi", "")}
    t0 = time.time()
    try:
        SCENES[i](S, ctx)
    except Exception:
        raise SceneError(f"STUDIO_ERROR scene {i + 1}:\n{traceback.format_exc()}")
    if sc.camera is None:
        raise SceneError(f"STUDIO_ERROR scene {i + 1}: tidak ada kamera (panggil S.camera(...)).")
    return sc, dur, time.time() - t0


# Tahap 1: bangun & cek semua scene dulu (cepat), agar kesalahan ketahuan sebelum render yang lama.
# Semua scene dicek walau ada yang gagal, lalu semua masalah dilaporkan sekaligus agar Claude memperbaikinya dalam
# satu putaran (bukan satu scene per percobaan).
todo = [(i, s) for i, s in enumerate(job["scenes"]) if only is None or i == only]
errors = []
for i, s in todo:
    try:
        sc, dur, took = build(i, s)
    except SceneError as e:
        errors.append(str(e))
        continue
    missing = S.check_host(i)
    if missing:
        errors.append(f"STUDIO_ERROR {missing}")
        continue
    problems = S.check_mascots(sorted({0, dur // 2, max(0, dur - 1)}))
    if problems:
        errors.append(f"STUDIO_ERROR scene {i + 1}: bagian karakter/benda tidak menempel. Geser bagian itu agar menancap sedikit ke bagian lain (atau attach ke anchor):\n- "
                      + "\n- ".join(problems))
        continue
    print(f"STUDIO_BUILT {i + 1} {took:.1f}s objects={len(bpy.data.objects)}", flush=True)
if errors:
    print(f"STUDIO_ERRORS {len(errors)} scene bermasalah, perbaiki semuanya:\n" + "\n\n".join(errors), flush=True)
    raise SystemExit(1)
if check_only:
    raise SystemExit(0)

gpu_logged = False
t_all = time.time()
for i, s in todo:
    try:
        sc, dur, _ = build(i, s)
    except SceneError as e:
        print(str(e), flush=True)
        raise SystemExit(1)
    end = dur - 1 if not max_frames else min(dur - 1, max_frames - 1)
    sc.frame_end = end
    folder = os.path.join(out_dir, f"s{i + 1}")
    os.makedirs(folder, exist_ok=True)
    sc.render.filepath = os.path.join(folder, "")
    sc.render.use_file_extension = True
    total = end + 1

    def on_write(scene, *_):
        global gpu_logged
        if not gpu_logged:  # modul gpu baru siap setelah Eevee merender
            gpu_logged = True
            try:
                import gpu
                print(f"STUDIO_GPU {gpu.platform.vendor_get()} | {gpu.platform.renderer_get()}", flush=True)
            except Exception as e:
                print(f"STUDIO_GPU tidak diketahui ({e})", flush=True)
        print(f"STUDIO_PROGRESS {i + 1} {scene.frame_current + 1} {total}", flush=True)

    bpy.app.handlers.render_write.clear()
    bpy.app.handlers.render_write.append(on_write)
    t1 = time.time()
    bpy.ops.render.render(animation=True)
    print(f"STUDIO_RENDERED {i + 1} {total} frames {time.time() - t1:.1f}s", flush=True)

print(f"STUDIO_DONE {time.time() - t_all:.1f}s", flush=True)
