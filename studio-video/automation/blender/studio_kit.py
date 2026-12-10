"""Kit Blender untuk Studio: dipakai oleh scene.py tulisan Claude (gaya "3D (Blender)").

Semua fungsi bekerja pada scene Blender aktif. Satuan: meter, frame (30 fps), derajat untuk rotasi.
Aset gratis (CC0) diambil dari Poly Haven lalu disimpan di folder cache, jadi render berikutnya tidak mengunduh ulang.
"""
import json
import math
import os
import re
import urllib.request

import bpy
from mathutils import Vector

UA = "AldiStudio/1.0 (render worker)"
CACHE = os.environ.get("STUDIO_ASSET_CACHE", os.path.join(os.path.expanduser("~"), ".studio-assets"))
_INDEX = {}
_BLOB_N = 0
BLOB_MAX_CELLS = 120  # sel metaball maksimum sepanjang sisi terpanjang satu blob (lebih banyak = lebih halus tapi lambat)


# ---------------------------------------------------------------- unduhan & pencarian Poly Haven

def _get(url, dest=None):
    if dest and os.path.exists(dest) and os.path.getsize(dest) > 0:
        return dest
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=120) as r:
        data = r.read()
    if dest is None:
        return data
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + ".part"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, dest)
    return dest


def _json(url, cache_name):
    path = os.path.join(CACHE, "api", cache_name)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    data = json.loads(_get(url))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f)
    return data


def _index(kind):
    if kind not in _INDEX:
        _INDEX[kind] = _json(f"https://api.polyhaven.com/assets?t={kind}", f"assets_{kind}.json")
    return _INDEX[kind]


def find_asset(kind, query, max_poly=None):
    """Id aset Poly Haven paling cocok untuk kata kunci (bahasa Inggris). kind: hdris | textures | models.
    max_poly: lewati model yang polycount-nya di atas batas ini (agar render tetap cepat)."""
    idx = _index(kind)
    if max_poly:
        idx = {k: v for k, v in idx.items() if (v.get("polycount") or 0) <= max_poly}
    if query in idx:
        return query
    words = [w for w in re.split(r"[^a-z0-9]+", query.lower()) if w]
    best, score = None, 0
    for aid, a in idx.items():
        # Cocokkan kata utuh (agar "rock" tidak memilih "rockingchair"); nama > tag > kategori.
        name_t = set(re.split(r"[^a-z0-9]+", (aid + " " + a.get("name", "")).lower()))
        tag_t = set(t for x in a.get("tags", []) for t in re.split(r"[^a-z0-9]+", x.lower()))
        cat_t = set(t for x in a.get("categories", []) for t in re.split(r"[^a-z0-9]+", x.lower()))
        s = sum(4 if w in name_t else 2 if w in tag_t else 1 if w in cat_t else 0 for w in words)
        s -= 0.01 * len(name_t)  # seri: pilih nama yang lebih ringkas
        if s > score:
            best, score = aid, s
    if not best:
        if max_poly:
            raise HeavyModel(f"Tidak ada model Poly Haven ringan untuk '{query}'; pakai S.tree / S.blob / S.lathe.")
        raise ValueError(f"Tidak ada aset Poly Haven ({kind}) yang cocok dengan '{query}'")
    return best


def list_assets(kind, query, n=10):
    """Untuk debug: daftar id yang cocok."""
    idx = _index(kind)
    words = [w for w in re.split(r"[^a-z0-9]+", query.lower()) if w]
    scored = []
    for aid, a in idx.items():
        hay = (aid + " " + a.get("name", "") + " " + " ".join(a.get("tags", []) + a.get("categories", []))).lower()
        s = sum(w in hay for w in words)
        if s:
            scored.append((s, aid))
    return [a for _, a in sorted(scored, reverse=True)[:n]]


def _files(aid):
    return _json(f"https://api.polyhaven.com/files/{aid}", f"files_{aid}.json")


# ---------------------------------------------------------------- dunia: langit, cahaya, kabut

def world_hdri(query="partly cloudy sky", strength=1.0, rotation=0.0, res="2k"):
    """Langit dan cahaya lingkungan dari HDRI Poly Haven (mis. 'night sky stars', 'forest', 'sunset')."""
    aid = find_asset("hdris", query)
    url = _files(aid)["hdri"][res]["hdr"]["url"]
    path = _get(url, os.path.join(CACHE, "hdri", os.path.basename(url)))
    w = bpy.context.scene.world or bpy.data.worlds.new("World")
    bpy.context.scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Rotation"].default_value[2] = math.radians(rotation)
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(path, check_existing=True)
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(coord.outputs["Generated"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], env.inputs["Vector"])
    nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    return aid


def world_color(color=(0.02, 0.03, 0.08), strength=1.0):
    """Langit satu warna (cepat, cocok untuk gaya kartun/studio)."""
    w = bpy.context.scene.world or bpy.data.worlds.new("World")
    bpy.context.scene.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes.get("Background") or w.node_tree.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (*color, 1)
    bg.inputs["Strength"].default_value = strength


def sun(energy=3.0, rotation=(50, 0, 30), color=(1, 0.95, 0.88), angle=2.0):
    data = bpy.data.lights.new("Sun", "SUN")
    data.energy = energy
    data.color = color
    data.angle = math.radians(angle)
    obj = bpy.data.objects.new("Sun", data)
    obj.rotation_euler = [math.radians(a) for a in rotation]
    bpy.context.collection.objects.link(obj)
    return obj


def area_light(location, energy=500.0, size=4.0, color=(1, 1, 1), look_at=(0, 0, 0)):
    data = bpy.data.lights.new("Area", "AREA")
    data.energy = energy
    data.size = size
    data.color = color
    obj = bpy.data.objects.new("Area", data)
    obj.location = location
    bpy.context.collection.objects.link(obj)
    _aim(obj, look_at)
    return obj


def point_light(location, energy=300.0, color=(1, 0.8, 0.5), radius=0.2):
    data = bpy.data.lights.new("Point", "POINT")
    data.energy = energy
    data.color = color
    data.shadow_soft_size = radius
    obj = bpy.data.objects.new("Point", data)
    obj.location = location
    bpy.context.collection.objects.link(obj)
    return obj


def fog(density=0.0, color=(0.6, 0.7, 0.9), size=200.0):
    """Dinonaktifkan: kabut volumetrik membuat seluruh gambar pucat keputihan (juga di density 0.004) dan memperlambat
    render. Tetap ada agar skrip lama tidak error."""
    return None


# ---------------------------------------------------------------- material

def material(color=(0.8, 0.8, 0.8), roughness=0.5, metallic=0.0, emission=None, emission_strength=0.0, name="Mat", alpha=1.0):
    """Material Principled sederhana. color dalam RGB 0..1 (linear)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    p = mat.node_tree.nodes.get("Principled BSDF")
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Roughness"].default_value = roughness
    p.inputs["Metallic"].default_value = metallic
    if emission is not None:
        key = "Emission Color" if "Emission Color" in p.inputs else "Emission"
        p.inputs[key].default_value = (*emission, 1)
        p.inputs["Emission Strength"].default_value = emission_strength or 1.0
    if alpha < 1.0:
        p.inputs["Alpha"].default_value = alpha
    return mat


def hex_color(h):
    """'#ff5a36' -> RGB linear 0..1 (untuk material)."""
    h = h.lstrip("#")
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb)


def texture_material(query="forest ground", scale=8.0, res="2k", name=None):
    """Material dari tekstur Poly Haven (diffuse + roughness + normal), diulang `scale` kali."""
    aid = find_asset("textures", query)
    f = _files(aid)

    def img(key):
        for k in (key, key.lower()):
            if k in f and res in f[k] and "jpg" in f[k][res]:
                url = f[k][res]["jpg"]["url"]
                return _get(url, os.path.join(CACHE, "tex", os.path.basename(url)))
        return None

    mat = bpy.data.materials.new(name or aid)
    mat.use_nodes = True
    nt = mat.node_tree
    p = nt.nodes.get("Principled BSDF")
    coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (scale, scale, scale)
    nt.links.new(coord.outputs["UV"], mapping.inputs["Vector"])
    for key, inp, colorspace in (("Diffuse", "Base Color", "sRGB"), ("Rough", "Roughness", "Non-Color"), ("nor_gl", None, "Non-Color")):
        path = img(key)
        if not path:
            continue
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = bpy.data.images.load(path, check_existing=True)
        t.image.colorspace_settings.name = colorspace
        nt.links.new(mapping.outputs["Vector"], t.inputs["Vector"])
        if inp:
            nt.links.new(t.outputs["Color"], p.inputs[inp])
        else:
            nm = nt.nodes.new("ShaderNodeNormalMap")
            nt.links.new(t.outputs["Color"], nm.inputs["Color"])
            nt.links.new(nm.outputs["Normal"], p.inputs["Normal"])
    return mat


# ---------------------------------------------------------------- objek

def _apply_mat(obj, mat):
    if mat is None:
        return
    if hasattr(obj.data, "materials"):
        obj.data.materials.clear()
        obj.data.materials.append(mat)


def ground(size=100.0, mat=None, location=(0, 0, 0), hills=0.0, seed=1):
    """Tanah datar (atau berbukit pelan jika hills > 0, dalam meter)."""
    bpy.ops.mesh.primitive_plane_add(size=size, location=location)
    obj = bpy.context.active_object
    obj.name = "Ground"
    if hills > 0:
        sub = obj.modifiers.new("Sub", "SUBSURF")
        sub.subdivision_type = "SIMPLE"
        sub.levels = sub.render_levels = 6
        tex = bpy.data.textures.new("Hills", "CLOUDS")
        tex.noise_scale = size / 6
        d = obj.modifiers.new("Hills", "DISPLACE")
        d.texture = tex
        d.strength = hills
    _apply_mat(obj, mat)
    bpy.ops.object.shade_smooth()
    return obj


def prim(kind="sphere", location=(0, 0, 0), scale=(1, 1, 1), rotation=(0, 0, 0), mat=None, name=None, bevel=0.0, smooth=True):
    """Bentuk dasar: sphere | cube | cylinder | cone | torus | plane. Untuk karakter kartun & benda sederhana."""
    ops = {
        "sphere": lambda: bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24),
        "cube": bpy.ops.mesh.primitive_cube_add,
        "cylinder": lambda: bpy.ops.mesh.primitive_cylinder_add(vertices=48),
        "cone": lambda: bpy.ops.mesh.primitive_cone_add(vertices=48),
        "torus": bpy.ops.mesh.primitive_torus_add,
        "plane": bpy.ops.mesh.primitive_plane_add,
    }
    ops[kind]()
    obj = bpy.context.active_object
    obj.location = location
    obj.scale = scale
    obj.rotation_euler = [math.radians(a) for a in rotation]
    if name:
        obj.name = name
    if bevel > 0:
        b = obj.modifiers.new("Bevel", "BEVEL")
        b.width = bevel
        b.segments = 4
    if smooth and kind != "cube":
        bpy.ops.object.shade_smooth()
    _apply_mat(obj, mat)
    return obj


def group(name, children, location=(0, 0, 0)):
    """Satukan beberapa objek di bawah satu empty agar bisa digerakkan bersama. Posisi anak tetap di dunia."""
    root = bpy.data.objects.new(name, None)
    root.location = location
    bpy.context.collection.objects.link(root)
    bpy.context.view_layer.update()
    for c in children:
        c = _o(c)
        mw = c.matrix_world.copy()
        c.parent = root
        c.matrix_parent_inverse = root.matrix_world.inverted()
        c.matrix_world = mw
    return root


def assemble(name, parts, location=None):
    """Rakit benda dari beberapa bagian (patung, monumen, kendaraan, bangunan, mesin, alat) menjadi SATU benda utuh.
    Semua bagian WAJIB saling menempel/menancap (bagian terbesar = badan utama); bagian yang melayang ditolak saat cek
    sebelum render. Kembalikan root empty untuk digerakkan bersama (S.key/S.cut/S.pop_in)."""
    bpy.context.view_layer.update()
    objs = [_o(p) for p in parts]
    if location is None:
        pts = [o.matrix_world.translation for o in objs] or [Vector((0, 0, 0))]
        location = (sum(p.x for p in pts) / len(pts), sum(p.y for p in pts) / len(pts), min(p.z for p in pts))
    root = group(name, objs, location)
    root["studio_assembly"] = name
    return root


def model(query, location=(0, 0, 0), rotation=(0, 0, 0), height=None, res="1k", name=None):
    """Impor model Poly Haven (mis. 'dead tree', 'rock', 'fern', 'boulder', 'wooden crate'). Kembali sebagai empty induk.
    height = tinggi akhir dalam meter (skala otomatis)."""
    words = set(re.split(r"[^a-z0-9]+", query.lower()))
    if words & {"tree", "trees", "palm", "pine", "forest", "bush", "plant"} and not words & {"stump", "log", "trunk"}:
        raise HeavyModel(f"S.model('{query}'): pakai S.tree(...) untuk pohon/tanaman (model Poly Haven terlalu berat).")
    aid = find_asset("models", query, max_poly=MODEL_MAX_POLY)
    g = _files(aid)["gltf"][res]["gltf"]
    base = os.path.join(CACHE, "models", aid, res)
    main = _get(g["url"], os.path.join(base, os.path.basename(g["url"])))
    for rel, info in g.get("include", {}).items():
        _get(info["url"], os.path.join(base, rel))
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=main)
    new = [o for o in bpy.data.objects if o not in before]
    faces = sum(len(me.polygons) for me in {o.data for o in new if o.type == "MESH"})
    if faces > MODEL_MAX_FACES:
        for o in new:
            bpy.data.objects.remove(o, do_unlink=True)
        raise HeavyModel(f"S.model('{query}') -> {aid} terlalu berat ({faces} face); pakai S.tree / S.blob / S.lathe.")
    _fast_alpha(new)
    tops = [o for o in new if o.parent is None or o.parent not in new]
    root = group(name or aid, tops)
    if height:
        bpy.context.view_layer.update()
        zs = [(o.matrix_world @ Vector(c)).z for o in new if o.type == "MESH" for c in o.bound_box]
        h = (max(zs) - min(zs)) if zs else 1
        root.scale = [height / max(h, 1e-4)] * 3
    root.location = location
    root.rotation_euler = [math.radians(a) for a in rotation]
    return root


MODEL_MAX_POLY = 150_000   # batas polycount (indeks Poly Haven) saat memilih model
MODEL_MAX_FACES = 400_000  # batas setelah impor; pohon Poly Haven bisa >3 juta face: render ~20x lebih lambat


class HeavyModel(ValueError):
    pass


def _fast_alpha(objs):
    """Transparansi BLENDED (lambat & berkedip di Eevee) diganti DITHERED."""
    for o in objs:
        for slot in getattr(o, "material_slots", []):
            m = slot.material
            if m is None:
                continue
            if getattr(m, "surface_render_method", "") == "BLENDED":
                m.surface_render_method = "DITHERED"
            elif hasattr(m, "blend_method") and m.blend_method == "BLEND":
                m.blend_method = "HASHED"


def duplicate(obj, location, rotation=(0, 0, 0), scale=None):
    """Salinan ringan (linked) dari objek atau empty hasil model(), termasuk anak-anaknya."""
    def dup(o, parent):
        c = o.copy()
        bpy.context.collection.objects.link(c)
        c.parent = parent
        for ch in o.children:
            dup(ch, c)
        return c
    c = dup(obj, None)
    c.location = location
    c.rotation_euler = [math.radians(a) for a in rotation]
    if scale is not None:
        c.scale = [scale] * 3 if isinstance(scale, (int, float)) else scale
    return c


def scatter(obj, count, area=(-20, 20, -20, 20), seed=1, scale=(0.7, 1.3), z=0.0, avoid=None):
    """Sebar salinan obj secara deterministik di area (xmin, xmax, ymin, ymax).
    avoid = [(x, y, radius), ...] titik yang dikosongkan (mis. jalur kamera / karakter)."""
    rnd = _Rand(seed)
    out = []
    tries = 0
    while len(out) < count and tries < count * 20:
        tries += 1
        x = rnd.uniform(area[0], area[1])
        y = rnd.uniform(area[2], area[3])
        if avoid and any((x - ax) ** 2 + (y - ay) ** 2 < r * r for ax, ay, r in avoid):
            continue
        s = rnd.uniform(*scale) * (obj.scale[0])
        out.append(duplicate(obj, (x, y, z), (0, 0, rnd.uniform(0, 360)), s))
    return out


def text3d(text, location=(0, 0, 0), size=1.0, extrude=0.08, mat=None, rotation=(90, 0, 0), align="CENTER", bevel=0.01):
    """Teks 3D tebal (judul/angka). Default berdiri tegak menghadap -Y."""
    curve = bpy.data.curves.new("Text", "FONT")
    curve.body = text
    curve.size = size
    curve.extrude = extrude
    curve.bevel_depth = bevel
    curve.align_x = align
    curve.align_y = "CENTER"
    obj = bpy.data.objects.new("Text", curve)
    obj.location = location
    obj.rotation_euler = [math.radians(a) for a in rotation]
    bpy.context.collection.objects.link(obj)
    if mat:
        curve.materials.append(mat)
    return obj


# ---------------------------------------------------------------- animasi & kamera

def key(obj, frame, location=None, rotation=None, scale=None, interpolation="BEZIER"):
    """Keyframe posisi/rotasi(derajat)/skala pada frame tertentu."""
    obj = _o(obj)
    if location is not None:
        obj.location = location
        obj.keyframe_insert("location", frame=frame)
    if rotation is not None:
        obj.rotation_euler = [math.radians(a) for a in rotation]
        obj.keyframe_insert("rotation_euler", frame=frame)
    if scale is not None:
        obj.scale = [scale] * 3 if isinstance(scale, (int, float)) else scale
        obj.keyframe_insert("scale", frame=frame)
    if obj.animation_data and obj.animation_data.action:
        _set_interp(obj.animation_data.action, interpolation)


def _set_interp(action, interpolation):
    curves = getattr(action, "fcurves", None)
    if curves is None:  # Blender 5: action berlapis
        curves = [fc for layer in action.layers for strip in layer.strips for bag in strip.channelbags for fc in bag.fcurves]
    for fc in curves:
        for kp in fc.keyframe_points:
            kp.interpolation = interpolation


def pop_in(obj, frame, duration=10, to_scale=None):
    """Objek muncul dari skala 0 dengan sedikit memantul."""
    obj = _o(obj)
    final = tuple(to_scale) if to_scale else tuple(obj.scale)
    key(obj, frame, scale=(0, 0, 0))
    key(obj, frame + int(duration * 0.7), scale=tuple(v * 1.12 for v in final))
    key(obj, frame + duration, scale=final)


def bob(obj, start, end, amp=0.1, period=30, axis=2):
    """Naik-turun halus (bernapas/melayang) antara frame start..end."""
    obj = _o(obj)
    base = list(obj.location)
    f, i = start, 0
    while f <= end:
        loc = list(base)
        loc[axis] += amp if i % 2 else -amp
        key(obj, f, location=loc)
        f += period // 2
        i += 1


def camera(shots, lens=35, dof=None):
    """Kamera dengan keyframe. shots = [(frame, (x,y,z) posisi, (x,y,z) titik yang dilihat), ...].
    Opsional lens per shot: (frame, pos, look, lens). dof = (objek_fokus, f_stop) untuk latar blur."""
    cam_data = bpy.data.cameras.new("Camera")
    cam_data.lens = lens
    cam = bpy.data.objects.new("Camera", cam_data)
    bpy.context.collection.objects.link(cam)
    target = bpy.data.objects.new("CamTarget", None)
    bpy.context.collection.objects.link(target)
    c = cam.constraints.new("TRACK_TO")
    c.target = target
    c.track_axis = "TRACK_NEGATIVE_Z"
    c.up_axis = "UP_Y"
    for s in shots:
        frame, pos, look = s[0], s[1], s[2]
        key(cam, frame, location=pos)
        key(target, frame, location=look)
        if len(s) > 3:
            cam_data.lens = s[3]
            cam_data.keyframe_insert("lens", frame=frame)
    if dof:
        cam_data.dof.use_dof = True
        cam_data.dof.focus_object = dof[0]
        cam_data.dof.aperture_fstop = dof[1]
    bpy.context.scene.camera = cam
    return cam


def cut(obj, frame_show=None, frame_hide=None):
    """Tampilkan/sembunyikan objek pada frame tertentu (untuk potongan shot dalam satu scene)."""
    obj = _o(obj)
    def vis(o, hidden, f):
        o.hide_render = hidden
        o.hide_viewport = hidden
        o.keyframe_insert("hide_render", frame=f)
        o.keyframe_insert("hide_viewport", frame=f)
        for ch in o.children:
            vis(ch, hidden, f)
    if frame_show is not None:
        if frame_show > 0:
            vis(obj, True, 0)
        vis(obj, False, frame_show)
    if frame_hide is not None:
        vis(obj, True, frame_hide)


def at(words, word, fallback, nth=1):
    """Frame (relatif awal scene) kata narasi ke-nth, atau fallback."""
    w = re.sub(r"[^\w]", "", word.lower())
    k = 0
    for x in words:
        if re.sub(r"[^\w]", "", x["t"].lower()).startswith(w):
            k += 1
            if k == nth:
                return x["s"]
    return fallback


def _aim(obj, look_at):
    d = Vector(look_at) - obj.location
    obj.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


class _Rand:
    """Acak deterministik (LCG) agar render selalu sama."""

    def __init__(self, seed):
        self.s = (seed * 2654435761) % (2 ** 32) or 1

    def random(self):
        self.s = (1664525 * self.s + 1013904223) % (2 ** 32)
        return self.s / 2 ** 32

    def uniform(self, a, b):
        return a + (b - a) * self.random()


def rand(seed):
    return _Rand(seed)


# ---------------------------------------------------------------- bentuk organik & props (v2)

def blob(parts, mat=None, name="Blob", resolution=0.06, location=(0, 0, 0)):
    """Bentuk organik halus dari gumpalan yang menyatu (metaball): badan + kepala hewan, awan, tetesan madu.
    parts = [((x,y,z) relatif, radius), ...] atau ((x,y,z), (sx,sy,sz)) untuk elipsoid. Bagian yang berdekatan menyatu mulus.
    Blob besar (bukit, awan raksasa) otomatis memakai detail lebih kasar agar tetap cepat."""
    global _BLOB_N
    _BLOB_N += 1
    # Nama unik tanpa titik: Blender menggabungkan semua metaball bernama "X", "X.001", ... menjadi satu keluarga yang
    # dihitung bersama dengan resolusi milik "X". Bukit besar + semak kecil lalu dihitung sebagai satu permukaan raksasa.
    fam = f"{re.sub(r'[^A-Za-z0-9_]', '', name) or 'Blob'}_{_BLOB_N}"
    lo = [min(p[0][k] - (p[1] if isinstance(p[1], (int, float)) else p[1][k]) for p in parts) for k in range(3)]
    hi = [max(p[0][k] + (p[1] if isinstance(p[1], (int, float)) else p[1][k]) for p in parts) for k in range(3)]
    resolution = max(resolution, max(h - l for h, l in zip(hi, lo)) / BLOB_MAX_CELLS)
    mb = bpy.data.metaballs.new(fam)
    mb.resolution = resolution
    mb.render_resolution = resolution * 0.6
    mb.threshold = 0.6
    for p in parts:
        loc, size = p[0], p[1]
        if isinstance(size, (int, float)):
            el = mb.elements.new(type="BALL")
            el.radius = size * 1.6
        else:
            el = mb.elements.new(type="ELLIPSOID")
            m = max(size)
            el.radius = m * 1.6
            # size_x/y/z adalah faktor skala elemen (bukan meter): ukuran akhir ~ radius x size. Dulu dikali radius lagi,
            # sehingga ukuran menjadi kuadrat (16 m -> 233 m, 0.3 m -> 0.07 m) dan bukit besar membuat Blender macet.
            el.size_x, el.size_y, el.size_z = (s / m for s in size)
        el.co = loc
        el.stiffness = 2.0
    obj = bpy.data.objects.new(fam, mb)
    obj.location = location
    bpy.context.collection.objects.link(obj)
    if mat:
        mb.materials.append(mat)
    return obj


def tube(points, radius=0.05, mat=None, name="Tube", taper=None, smooth=True):
    """Tabung lentur mengikuti titik-titik (kaki, lengan, antena, batang bunga, akar, kabel).
    points = [(x,y,z), ...] minimal 2 titik. taper = (r_awal, r_akhir) untuk ujung mengecil."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = radius
    cu.bevel_resolution = 6
    cu.use_fill_caps = True
    sp = cu.splines.new("BEZIER" if smooth else "POLY")
    if smooth:
        sp.bezier_points.add(len(points) - 1)
        for bp, pt in zip(sp.bezier_points, points):
            bp.co = pt
            bp.handle_left_type = bp.handle_right_type = "AUTO"
        if taper:
            n = len(points) - 1
            for k, bp in enumerate(sp.bezier_points):
                bp.radius = (taper[0] + (taper[1] - taper[0]) * k / max(n, 1)) / radius
    else:
        sp.points.add(len(points) - 1)
        for bp, pt in zip(sp.points, points):
            bp.co = (*pt, 1)
    obj = bpy.data.objects.new(name, cu)
    bpy.context.collection.objects.link(obj)
    if mat:
        cu.materials.append(mat)
    return obj


def lathe(profile, mat=None, name="Lathe", location=(0, 0, 0), segments=64):
    """Benda bulat-putar dari profil [(radius, z), ...] dari bawah ke atas: toples, gelas, mangkuk, vas, pot,
    botol, jamur, batang pohon, lampu. Contoh toples: [(0,0),(0.5,0),(0.55,0.1),(0.55,0.9),(0.4,1.0),(0.4,1.1),(0,1.1)]."""
    verts, faces = [], []
    n = len(profile)
    for i in range(segments):
        a = 2 * math.pi * i / segments
        for r, z in profile:
            verts.append((r * math.cos(a), r * math.sin(a), z))
    for i in range(segments):
        j = (i + 1) % segments
        for k in range(n - 1):
            faces.append((i * n + k, j * n + k, j * n + k + 1, i * n + k + 1))
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.validate()
    obj = bpy.data.objects.new(name, me)
    obj.location = location
    bpy.context.collection.objects.link(obj)
    for poly in me.polygons:
        poly.use_smooth = True
    m = obj.modifiers.new("Weld", "WELD")
    m.merge_threshold = 1e-4
    _apply_mat(obj, mat)
    return obj


def polygon(n=6, radius=1.0, start_deg=90):
    """Titik-titik segi-n beraturan (untuk shape): 6 = heksagon sarang lebah, 5 = segilima."""
    return [(radius * math.cos(math.radians(start_deg + 360 * i / n)), radius * math.sin(math.radians(start_deg + 360 * i / n))) for i in range(n)]


def star(points=5, outer=1.0, inner=0.45):
    pts = []
    for i in range(points * 2):
        r = outer if i % 2 == 0 else inner
        a = math.radians(90 + 180 * i / points)
        pts.append((r * math.cos(a), r * math.sin(a)))
    return pts


def shape(points2d, depth=0.2, bevel=0.03, mat=None, name="Shape", location=(0, 0, 0), rotation=(0, 0, 0)):
    """Bentuk 2D (titik (x,y)) yang ditebalkan dengan tepi membulat: heksagon, daun, hati, bintang, perisai, ikon.
    Berbaring di bidang XY; putar rotation=(90,0,0) agar berdiri menghadap -Y."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "2D"
    cu.fill_mode = "BOTH"
    cu.extrude = depth / 2
    cu.bevel_depth = bevel
    cu.bevel_resolution = 4
    sp = cu.splines.new("POLY")
    sp.points.add(len(points2d) - 1)
    for p, (x, y) in zip(sp.points, points2d):
        p.co = (x, y, 0, 1)
    sp.use_cyclic_u = True
    obj = bpy.data.objects.new(name, cu)
    obj.location = location
    obj.rotation_euler = [math.radians(a) for a in rotation]
    bpy.context.collection.objects.link(obj)
    if mat:
        cu.materials.append(mat)
    return obj


_TREE_COLORS = {"round": ("#5cb85c", "#8a5a3b"), "pine": ("#2f8f5b", "#7a4e34"), "palm": ("#4caf50", "#a7784f"),
                "autumn": ("#f0a030", "#8a5a3b"), "blossom": ("#f7a8c8", "#7a4e34")}


def tree(location=(0, 0, 0), height=3.0, kind="round", seed=1, leaf=None, trunk=None, name="Tree", low=False):
    """Pohon kartun ringan & cerah (jauh lebih cepat dirender daripada S.model). kind: round | pine | palm | autumn | blossom.
    leaf/trunk = warna hex opsional. low=True: gaya low-poly bersegi (untuk diorama). Kembalikan empty induk
    (pakai S.duplicate untuk hutan, S.key/S.pop_in untuk animasi)."""
    r = rand(seed)
    shape = "round" if kind in ("autumn", "blossom") else kind
    lc, tc = _TREE_COLORS.get(kind, _TREE_COLORS["round"])
    leaf_m = material(hex_color(leaf or lc), 0.6, name=name + "Leaf")
    trunk_m = material(hex_color(trunk or tc), 0.75, name=name + "Trunk")
    parts = []
    u = height / 3.0
    if shape == "pine":
        parts.append(lathe([(0.16 * u, 0), (0.12 * u, 0.9 * u), (0, 0.95 * u)], trunk_m, name + "Trunk"))
        for k, (rad, z0, h) in enumerate([(0.95, 0.55, 1.1), (0.75, 1.25, 0.95), (0.52, 1.9, 0.9)]):
            parts.append(lathe([(0, z0 * u), (rad * u, z0 * u), (rad * 0.9 * u, (z0 + 0.06) * u), (0, (z0 + h) * u)],
                               leaf_m, f"{name}Cone{k}", segments=32))
    elif shape == "palm":
        lean = r.uniform(0.2, 0.45) * u
        pts = [(0, 0, 0), (lean * 0.3, 0, 1.1 * u), (lean, 0, 2.6 * u)]
        parts.append(tube(pts, 0.12 * u, trunk_m, name + "Trunk", taper=(0.14 * u, 0.08 * u)))
        top = Vector((lean, 0, 2.6 * u))
        for k in range(7):
            a = 2 * math.pi * k / 7 + r.uniform(-0.2, 0.2)
            d = Vector((math.cos(a), math.sin(a), 0))
            leaf_pts = [tuple(top), tuple(top + d * 0.6 * u + Vector((0, 0, 0.25 * u))),
                        tuple(top + d * 1.2 * u + Vector((0, 0, 0.05 * u))), tuple(top + d * 1.55 * u - Vector((0, 0, 0.45 * u)))]
            parts.append(tube(leaf_pts, 0.1 * u, leaf_m, f"{name}Frond{k}", taper=(0.12 * u, 0.02 * u)))
        for k in range(3):
            parts.append(prim("sphere", tuple(top + Vector((0.12 * math.cos(k * 2.1) * u, 0.12 * math.sin(k * 2.1) * u, -0.12 * u))),
                              (0.1 * u,) * 3, mat=material(hex_color("#7a5230"), 0.6, name=name + "Coco")))
    else:
        parts.append(lathe([(0.2 * u, 0), (0.13 * u, 0.4 * u), (0.11 * u, 1.4 * u), (0, 1.5 * u)], trunk_m, name + "Trunk"))
        for k in range(6):
            a = 2 * math.pi * k / 6 + r.uniform(-0.3, 0.3)
            rad = r.uniform(0.5, 0.65) * u
            c = (math.cos(a) * 0.45 * u, math.sin(a) * 0.35 * u, r.uniform(1.75, 2.1) * u)
            parts.append(prim("sphere", c, (rad, rad, rad * 0.9), mat=leaf_m))
        parts.append(prim("sphere", (0, 0, 2.35 * u), (0.68 * u, 0.68 * u, 0.6 * u), mat=leaf_m))
    for o in parts:
        if o.type == "MESH" and o.name.startswith("Sphere"):
            o.name = name + "Puff"
    if low:
        _lowpoly(parts)
    root = group(name, parts)
    root.location = location
    return root


def _lowpoly(objs, ratio=0.12):
    """Jadikan mesh bersegi & datar (gaya low-poly): kurangi poligon lalu matikan shading halus."""
    for o in objs:
        if o.type != "MESH":
            continue
        if len(o.data.polygons) > 60:
            d = o.modifiers.new("Low", "DECIMATE")
            d.ratio = ratio
        for poly in o.data.polygons:
            poly.use_smooth = False


# ---------------------------------------------------------------- diorama infografis (low-poly)

def sky(top="#3f93e8", bottom="#dff1ff", strength=1.45):
    """Langit gradasi bersih (atas -> cakrawala) tanpa foto: latar diorama/infografis. Juga memberi cahaya lingkungan."""
    w = bpy.context.scene.world or bpy.data.worlds.new("World")
    bpy.context.scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (*hex_color(bottom), 1)
    ramp.color_ramp.elements[1].position = 0.55
    ramp.color_ramp.elements[1].color = (*hex_color(top), 1)
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(tc.outputs["Generated"], sep.inputs[0])
    nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    return w


def speckle(color, color2=None, scale=34.0, roughness=0.85, name="Speckle"):
    """Material berbintik (tanah, pasir, kerikil, batuan) untuk lapisan potongan diorama."""
    c1 = hex_color(color) if isinstance(color, str) else tuple(color)
    c2 = hex_color(color2) if isinstance(color2, str) else (tuple(color2) if color2 else tuple(v * 0.7 for v in c1))
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    p = nt.nodes.get("Principled BSDF")
    p.inputs["Roughness"].default_value = roughness
    noise = nt.nodes.new("ShaderNodeTexVoronoi")
    noise.inputs["Scale"].default_value = scale
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "CONSTANT"
    ramp.color_ramp.elements[0].color = (*c2, 1)
    ramp.color_ramp.elements[1].position = 0.13
    ramp.color_ramp.elements[1].color = (*c1, 1)
    nt.links.new(noise.outputs["Distance"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], p.inputs["Base Color"])
    return mat


def _extrude_xz(points, y0, y1, mat, name):
    """Poligon 2D (x, z) dari kiri ke kanan lalu kembali, ditebalkan sepanjang Y dari y0 (depan) ke y1 (belakang)."""
    n = len(points)
    verts = [(x, y0, z) for x, z in points] + [(x, y1, z) for x, z in points]
    faces = [tuple(range(n))[::-1], tuple(range(n, 2 * n))]
    faces += [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.validate()
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    for poly in me.polygons:
        poly.use_smooth = False
    _apply_mat(obj, mat)
    return obj


class Cutaway:
    """Hasil S.cutaway(): .root (empty induk), .height(x) tinggi permukaan di x (untuk menaruh pohon/Robo/partikel),
    .front_y (y muka potongan, bagian depan yang menghadap kamera), .layer_z(i, x) batas atas lapisan ke-i di x."""

    def __init__(self, root, prof, tops, front_y):
        self.root, self._prof, self._tops, self.front_y = root, prof, tops, front_y

    @staticmethod
    def _interp(pts, x):
        if x <= pts[0][0]:
            return pts[0][1]
        for (x0, z0), (x1, z1) in zip(pts, pts[1:]):
            if x0 <= x <= x1:
                return z0 + (z1 - z0) * (x - x0) / max(x1 - x0, 1e-6)
        return pts[-1][1]

    def height(self, x):
        return self._interp(self._prof, x)

    def layer_z(self, i, x):
        return self._interp(self._tops[i], x)


def cutaway(profile, depth=5.0, layers=(("#c99a5b", 0.5), ("#8a7a6a", 1.2), ("#6a6f78", None)), base=-2.5,
            grass="#6dbb4a", grass_thickness=0.08, soil_edge="#5a3a22", location=(0, 0, 0), name="Cutaway", samples=4):
    """Potongan dunia berlapis gaya infografis (mis. gunung terbelah). profile = [(x, z), ...] permukaan dari kiri ke
    kanan. layers = [(warna_hex, tebal_meter | None = sampai dasar), ...] dari atas ke bawah; warna bisa (hex, hex2)
    untuk bintik. Muka potongan menghadap kamera (-Y) di y = -depth/2. Kembalikan Cutaway (lihat .height(x))."""
    # perhalus profil sedikit agar lereng tidak terlalu bersudut tapi tetap low-poly
    prof = []
    for (x0, z0), (x1, z1) in zip(profile, profile[1:]):
        for k in range(samples):
            t = k / samples
            prof.append((x0 + (x1 - x0) * t, z0 + (z1 - z0) * (0.5 - 0.5 * math.cos(math.pi * t))))
    prof.append(profile[-1])
    y0, y1 = -depth / 2, depth / 2
    parts, tops = [], []
    top = [(x, z) for x, z in prof]
    edge = material(hex_color(soil_edge), 0.8, name=name + "Edge")
    gmat = material(hex_color(grass), 0.8, name=name + "Grass")
    # rumput tipis di atas + tepi tanah gelap
    gbot = [(x, z - grass_thickness) for x, z in top]
    parts.append(_extrude_xz(top + gbot[::-1], y0, y1, gmat, name + ".grass"))
    ebot = [(x, z - grass_thickness - 0.07) for x, z in top]
    parts.append(_extrude_xz(gbot + ebot[::-1], y0, y1, edge, name + ".edge"))
    cur = ebot
    for i, layer in enumerate(layers):
        col, th = layer[0], layer[1]
        c1, c2 = (col if isinstance(col, (tuple, list)) else (col, None))
        tops.append(cur)
        if th is None:
            nxt = [(x, base) for x, _ in cur]
        else:
            nxt = [(x, max(base, z - th)) for x, z in cur]
        parts.append(_extrude_xz(cur + nxt[::-1], y0, y1, speckle(c1, c2, name=f"{name}L{i}"), f"{name}.layer{i}"))
        cur = nxt
        if th is None:
            break
    root = group(name, parts)
    root.location = location
    return Cutaway(root, [(x + location[0], z + location[2]) for x, z in prof],
                   [[(x + location[0], z + location[2]) for x, z in t] for t in tops], y0 + location[1])


def water_block(x0, x1, z_top, z_bottom=-2.5, depth=5.0, color="#2f7fc4", name="Water"):
    """Blok air (laut/danau) berbentuk balok dengan muka depan terpotong seperti diorama."""
    mat = material(hex_color(color), 0.08, name=name)
    # Blok air biasanya menembus tanah di bawah dasar laut. Muka yang sebidang dengan potongan tanah membuat gambar
    # berkedip (z-fighting), jadi semua sisi kecuali permukaan air dimundurkan sedikit: tanah selalu menang di area tumpang.
    e = 0.025
    lo, hi = min(x0, x1) + e, max(x0, x1) - e
    return _extrude_xz([(lo, z_top), (hi, z_top), (hi, z_bottom + e), (lo, z_bottom + e)], -depth / 2 + e, depth / 2 - e, mat, name)


def flow(points, start, end, count=20, travel=60, kind="hex", size=0.08, color="#ffffff", spread=0.25, seed=1,
         emission=0.6, name="Flow"):
    """Partikel yang terus mengalir sepanjang jalur points [(x,y,z), ...] dari frame start sampai end: uap heksagon
    naik (kind="hex"), tetes hujan/air (kind="drop"), butiran (kind="ball"). travel = frame untuk satu perjalanan
    penuh. spread = sebaran acak di sekitar jalur (meter). Kembalikan empty induk."""
    r = rand(seed)
    mat = material(hex_color(color), 0.4, emission=hex_color(color) if emission else None, emission_strength=emission,
                   name=name + "Mat")
    if kind == "hex":
        base = shape(polygon(6, size), size * 0.3, size * 0.12, mat, name + "Base", rotation=(90, 0, 0))
    elif kind == "drop":
        base = lathe([(0, -size), (size * 0.6, -size * 0.6), (size * 0.5, 0), (size * 0.2, size * 0.8), (0, size * 1.3)],
                     mat, name + "Base", segments=10)
    else:
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=size)
        base = bpy.context.active_object
        base.name = name + "Base"
        _apply_mat(base, mat)
    pts = [Vector(p) for p in points]
    seg = [(a - b).length for a, b in zip(pts[1:], pts)]
    total = sum(seg) or 1.0
    cum = [0.0]
    for L in seg:
        cum.append(cum[-1] + L)
    copies = []
    for i in range(count):
        o = base.copy()
        bpy.context.collection.objects.link(o)
        off = Vector((r.uniform(-spread, spread), r.uniform(-spread * 0.3, spread * 0.3), r.uniform(-spread, spread)))
        sc = r.uniform(0.7, 1.25)
        t0 = start + int(travel * i / count) - travel
        while t0 < end:
            a, b = max(t0, start), min(t0 + travel, end)
            for p, c in zip(pts, cum):
                f = t0 + int(travel * c / total)
                if a <= f <= b:
                    key(o, f, location=tuple(p + off), interpolation="LINEAR")
            for f, s_ in ((t0, 0.0), (t0 + 4, sc), (t0 + travel - 4, sc), (t0 + travel, 0.0)):
                if a <= f <= b:
                    key(o, f, scale=(s_, s_, s_), interpolation="LINEAR")
            t0 += travel
        if o.animation_data is None:
            o.scale = (0, 0, 0)
        copies.append(o)
    base.hide_render = True
    base.hide_viewport = True
    return group(name, copies + [base])


# ---------------------------------------------------------------- sinematik & detail (v3): luar angkasa, planet, api, debu

def _mesh(name, verts, faces, mat=None, smooth=False):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.validate()
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    for poly in me.polygons:
        poly.use_smooth = smooth
    _apply_mat(obj, mat)
    return obj


def _no_shadow(obj):
    for attr in ("visible_shadow",):
        if hasattr(obj, attr):
            setattr(obj, attr, False)


def bevel(objs, width=0.02, segments=2):
    """Tepi membulat tipis pada mesh: objek low-poly (roket, bangunan, mesin, panel) tampak nyata dan premium."""
    for o in objs if isinstance(objs, (list, tuple)) else [objs]:
        o = _o(o)
        if o.type == "MESH":
            b = o.modifiers.new("Bevel", "BEVEL")
            b.width = width
            b.segments = segments
            b.limit_method = "ANGLE"
    return objs


def stars(count=700, radius=100.0, size=0.16, seed=1, center=(0, 0, 0), strength=6.0):
    """Bintang-bintang kecil bercahaya di sekeliling (satu objek ringan). Untuk luar angkasa/malam."""
    r = rand(seed)
    verts, faces = [], []
    dirs = ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1))
    tris = ((0, 2, 4), (2, 1, 4), (1, 3, 4), (3, 0, 4), (2, 0, 5), (1, 2, 5), (3, 1, 5), (0, 3, 5))
    for _ in range(count):
        z = r.uniform(-1, 1)
        a = r.uniform(0, 2 * math.pi)
        k = math.sqrt(1 - z * z)
        c = Vector(center) + Vector((k * math.cos(a), k * math.sin(a), z)) * radius * r.uniform(0.85, 1.0)
        sz = size * r.uniform(0.45, 1.7) * radius / 100
        b = len(verts)
        verts += [tuple(c + Vector(d) * sz) for d in dirs]
        faces += [tuple(b + i for i in t) for t in tris]
    mat = material((1, 1, 1), 1.0, emission=(1, 0.96, 0.88), emission_strength=strength, name="Stars")
    obj = _mesh("Stars", verts, faces, mat)
    _no_shadow(obj)
    return obj


def space(color="#081426", strength=0.5, star_count=700, seed=1):
    """Latar luar angkasa sinematik: langit biru-navy gelap + bintang. Tambahkan S.sun kuat dari satu sisi sebagai
    cahaya Matahari (key) dan S.area_light lemah kebiruan dari sisi lain sebagai rim/fill."""
    world_color(hex_color(color), strength)
    return stars(star_count, seed=seed) if star_count else None


def _nodes(mat):
    mat.use_nodes = True
    nt = mat.node_tree
    return nt, nt.nodes.get("Principled BSDF")


def _ramp(nt, stops, interpolation="LINEAR"):
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = interpolation
    el = ramp.color_ramp.elements
    while len(el) < len(stops):
        el.new(0.5)
    for e, (pos, col) in zip(el, stops):
        e.position = pos
        e.color = (*(hex_color(col) if isinstance(col, str) else col), 1)
    return ramp


class _Out:
    """Pembungkus agar node normalisasi bisa dipakai seperti TexCoord (tc.outputs["Object"])."""

    def __init__(self, sock):
        self.outputs = {"Object": sock}


def _unit_coords(nt):
    """Koordinat objek yang dinormalisasi ke bola satuan: pola tekstur planet sama di jari-jari berapa pun."""
    tc = nt.nodes.new("ShaderNodeTexCoord")
    vm = nt.nodes.new("ShaderNodeVectorMath")
    vm.operation = "NORMALIZE"
    nt.links.new(tc.outputs["Object"], vm.inputs[0])
    return _Out(vm.outputs["Vector"])


def _planet_mat(kind, color, seed):
    mat = bpy.data.materials.new("Planet_" + kind)
    nt, p = _nodes(mat)
    tc = _unit_coords(nt)
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = {"earth": 1.6, "moon": 3.0, "mars": 2.2}.get(kind, 2.0)
    noise.inputs["Detail"].default_value = 8
    noise.inputs["Roughness"].default_value = 0.58
    if "W" in noise.inputs:
        noise.noise_dimensions = "4D"
        noise.inputs["W"].default_value = seed * 1.7
    nt.links.new(tc.outputs["Object"], noise.inputs["Vector"])
    if kind == "earth":
        ramp = _ramp(nt, [(0.0, "#123f86"), (0.5, "#1d63b8"), (0.53, "#d9c98d"), (0.56, "#5aa645"), (0.66, "#2f7d36"),
                          (0.75, "#8b7d58")])
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(tc.outputs["Object"], sep.inputs[0])
        ab = nt.nodes.new("ShaderNodeMath")
        ab.operation = "ABSOLUTE"
        nt.links.new(sep.outputs["Z"], ab.inputs[0])
        cap = _ramp(nt, [(0.0, (0, 0, 0)), (0.8, (0, 0, 0)), (0.86, (1, 1, 1))])
        nt.links.new(ab.outputs[0], cap.inputs["Fac"])
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.inputs["B"].default_value = (0.95, 0.97, 1.0, 1)
        nt.links.new(cap.outputs["Color"], mix.inputs["Factor"])
        nt.links.new(ramp.outputs["Color"], mix.inputs["A"])
        nt.links.new(mix.outputs["Result"], p.inputs["Base Color"])
        p.inputs["Roughness"].default_value = 0.45
    else:
        stops = {"moon": [(0.3, "#6f6c68"), (0.55, "#a8a49e"), (0.75, "#c9c5bf")],
                 "mars": [(0.3, "#8e3b1f"), (0.55, "#c4632f"), (0.75, "#e09a5f")]}.get(kind)
        if stops is None:
            c = hex_color(color or "#9aa7b8")
            stops = [(0.3, tuple(v * 0.7 for v in c)), (0.7, c)]
        ramp = _ramp(nt, stops)
        nt.links.new(ramp.outputs["Color"], p.inputs["Base Color"])
        p.inputs["Roughness"].default_value = 0.9
        if kind == "moon":  # kawah: bump dari voronoi
            vor = nt.nodes.new("ShaderNodeTexVoronoi")
            vor.inputs["Scale"].default_value = 5.0
            nt.links.new(tc.outputs["Object"], vor.inputs["Vector"])
            bump = nt.nodes.new("ShaderNodeBump")
            bump.inputs["Strength"].default_value = 0.6
            nt.links.new(vor.outputs["Distance"], bump.inputs["Height"])
            nt.links.new(bump.outputs["Normal"], p.inputs["Normal"])
    nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    return mat


def _shell(parent, name, radius, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32, radius=radius)
    o = bpy.context.active_object
    bpy.ops.object.shade_smooth()
    _apply_mat(o, mat)
    _no_shadow(o)
    return _part(o, parent, name)


def planet(location=(0, 0, 0), radius=1.0, kind="earth", color=None, seed=1, spin=0.0, start=0, end=None,
           atmosphere=True, clouds=True, name="Planet"):
    """Bola planet detail: kind "earth" (laut biru, benua hijau-coklat, es kutub, awan, atmosfer tipis bercahaya),
    "moon" (abu-abu berkawah), "mars" (merah-oranye), "plain" (warna color). spin = derajat putaran dari start ke end.
    Kembalikan root empty (gerakkan/skala root; S.key bekerja padanya)."""
    root = _empty(name, None, location)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=96, ring_count=48, radius=radius)
    body = bpy.context.active_object
    bpy.ops.object.shade_smooth()
    _apply_mat(body, _planet_mat(kind, color, seed))
    _part(body, root, name + ".body")
    if kind == "earth" and clouds:
        cm = bpy.data.materials.new(name + "Clouds")
        nt, p = _nodes(cm)
        tc = _unit_coords(nt)
        n = nt.nodes.new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value = 2.6
        n.inputs["Detail"].default_value = 6
        nt.links.new(tc.outputs["Object"], n.inputs["Vector"])
        ramp = _ramp(nt, [(0.6, (0, 0, 0)), (0.72, (1, 1, 1))])
        nt.links.new(n.outputs["Fac"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], p.inputs["Alpha"])
        p.inputs["Base Color"].default_value = (1, 1, 1, 1)
        p.inputs["Roughness"].default_value = 0.9
        if hasattr(cm, "blend_method"):
            cm.blend_method = "HASHED"
        _shell(root, name + ".clouds", radius * 1.012, cm)
    if atmosphere and kind in ("earth", "mars", "plain"):
        am = bpy.data.materials.new(name + "Atmo")
        am.use_nodes = True
        nt = am.node_tree
        nt.nodes.clear()
        lw = nt.nodes.new("ShaderNodeLayerWeight")
        lw.inputs["Blend"].default_value = 0.35
        pw = nt.nodes.new("ShaderNodeMath")
        pw.operation = "POWER"
        pw.inputs[1].default_value = 2.5
        nt.links.new(lw.outputs["Facing"], pw.inputs[0])
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = (*hex_color("#7cc8ff" if kind != "mars" else "#ffb38a"), 1)
        em.inputs["Strength"].default_value = 2.5
        tr = nt.nodes.new("ShaderNodeBsdfTransparent")
        mix = nt.nodes.new("ShaderNodeMixShader")
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        nt.links.new(pw.outputs[0], mix.inputs[0])
        nt.links.new(tr.outputs[0], mix.inputs[1])
        nt.links.new(em.outputs[0], mix.inputs[2])
        nt.links.new(mix.outputs[0], out.inputs["Surface"])
        if hasattr(am, "blend_method"):
            am.blend_method = "BLEND"
        if hasattr(am, "use_backface_culling"):
            am.use_backface_culling = True
        _shell(root, name + ".atmo", radius * 1.05, am)
    if spin:
        f1 = end if end is not None else bpy.context.scene.frame_end
        key(root, start, rotation=(0, 0, 0), interpolation="LINEAR")
        key(root, f1, rotation=(0, 0, spin), interpolation="LINEAR")
    return root


def crater_ground(size=40.0, craters=30, seed=1, flat=3.0, color="#8e8a84", color2="#66635e", low=False,
                  res=150, name="CraterGround"):
    """Permukaan berkawah (Bulan, asteroid, planet tandus) berpusat di (0,0,0). Lingkaran tengah selebar flat meter
    dibiarkan datar di z=0 untuk pendarat, astronaut, atau maskot. low=True = sisi bersudut (gaya low-poly)."""
    r = rand(seed)
    cr = []
    for _ in range(craters):
        for _try in range(30):
            rad = r.uniform(0.35, 2.2) * (2.2 if r.random() < 0.12 else 1.0)
            x, y = r.uniform(-size / 2, size / 2), r.uniform(-size / 2, size / 2)
            if math.hypot(x, y) > flat + rad * 1.6:
                break
        cr.append((x, y, rad))

    def h(x, y):
        z = 0.0
        for cx, cy, rad in cr:
            d = math.hypot(x - cx, y - cy) / rad
            if d < 1:
                z += rad * (0.2 * (d * d - 1) + 0.06 * d ** 4)
            elif d < 2.2:
                z += rad * 0.06 * math.exp(-((d - 1) / 0.35) ** 2)
        dist = math.hypot(x, y)
        fade = min(1.0, max(0.0, (dist - flat) / max(flat, 1.0)))
        z += fade * (0.25 * math.sin(x * 0.31 + 1.3) * math.cos(y * 0.27) + 0.08 * math.sin(x * 1.3 + y * 0.9))
        return z

    n = res if not low else min(res, 70)
    verts = []
    for j in range(n + 1):
        for i in range(n + 1):
            x = -size / 2 + size * i / n
            y = -size / 2 + size * j / n
            verts.append((x, y, h(x, y)))
    faces = [(j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i)
             for j in range(n) for i in range(n)]
    return _mesh(name, verts, faces, speckle(color, color2, scale=6, name=name + "Mat"), smooth=not low)


def flame(location=(0, 0, 0), length=1.5, radius=0.3, start=0, end=None, rotation=(0, 0, 0), color="#ff9a2e",
          core="#fff1b8", strength=10.0, light=True, seed=1, name="Flame"):
    """Api bercahaya berlapis yang berkedip (roket, mesin jet, obor). Menyembur ke -Z dari location; rotation
    (derajat) memutar arahnya. Kembalikan root: S.key skala root (0 -> 1) untuk menyalakan/mematikan."""
    root = _empty(name, None, location)
    root.rotation_euler = [math.radians(a) for a in rotation]
    L, R = length, radius
    prof = [(0, -L), (R * 0.3, -L * 0.82), (R * 0.75, -L * 0.5), (R, -L * 0.18), (R * 0.92, 0), (0, 0.01)]
    outer = lathe(prof, material(hex_color(color), 0.5, emission=hex_color(color), emission_strength=strength,
                                 name=name + "Outer"), name + ".outer", segments=24)
    inner = lathe([(rr * 0.55, z * 0.6) for rr, z in prof], material(hex_color(core), 0.5, emission=hex_color(core),
                  emission_strength=strength * 1.5, name=name + "Core"), name + ".core", segments=24)
    for o in (outer, inner):
        _part(o, root, o.name)
        _no_shadow(o)
    if light:
        lo = point_light((0, 0, 0), energy=400 * max(R, 0.2) * 4, color=hex_color(color), radius=R * 0.3)
        _part(lo, root, name + ".light")
        lo.location = (0, 0, -L * 0.7)
        if hasattr(lo.data, "use_shadow"):
            lo.data.use_shadow = False
    r = rand(seed)
    f1 = end if end is not None else bpy.context.scene.frame_end
    for f in range(start, f1 + 1, 2):
        w = r.uniform(0.88, 1.1)
        key(outer, f, scale=(w, w, r.uniform(0.82, 1.15)), interpolation="LINEAR")
        w2 = r.uniform(0.9, 1.1)
        key(inner, f, scale=(w2, w2, r.uniform(0.85, 1.1)), interpolation="LINEAR")
    return root


def puff(location, frame, count=14, radius=1.5, duration=45, color="#d6d1c9", rise=0.4, seed=1, name="Puff"):
    """Kepulan debu/asap yang mengembang ke segala arah lalu menghilang, mulai pada frame: pendaratan, roket
    meluncur (asap di landasan), benturan. Kembalikan empty induk."""
    r = rand(seed)
    mat = material(hex_color(color), 0.95, name=name + "Mat")
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=1)
    base = bpy.context.active_object
    bpy.ops.object.shade_smooth()
    base.name = name + "Base"
    _apply_mat(base, mat)
    base.hide_render = base.hide_viewport = True
    c = Vector(location)
    out = []
    for i in range(count):
        a = 2 * math.pi * i / count + r.uniform(-0.3, 0.3)
        d = radius * r.uniform(0.55, 1.0)
        p0 = c + Vector((math.cos(a) * 0.15, math.sin(a) * 0.15, 0.05))
        p1 = c + Vector((math.cos(a) * d, math.sin(a) * d, rise * r.uniform(0.3, 1.0)))
        sz = radius * r.uniform(0.16, 0.3)
        o = base.copy()
        o.hide_render = o.hide_viewport = False
        bpy.context.collection.objects.link(o)
        key(o, frame, location=tuple(p0), scale=(0, 0, 0))
        key(o, frame + int(duration * 0.35), scale=(sz, sz, sz * 0.8))
        key(o, frame + int(duration * 0.7), location=tuple(p1))
        key(o, frame + duration, scale=(0, 0, 0))
        out.append(o)
    return group(name, out + [base])


def smooth(obj, levels=2):
    """Haluskan mesh (subdivision) - untuk badan karakter dari prim agar tidak bersudut."""
    m = obj.modifiers.new("Smooth", "SUBSURF")
    m.levels = m.render_levels = min(levels, 2)
    return obj


def outline(obj, thickness=0.02, color=(0.02, 0.015, 0.01)):
    """Garis tepi kartun (inverted hull) di sekeliling objek mesh/metaball - membuat karakter lebih 'kartun 3D'."""
    if obj.type not in ("MESH", "CURVE", "FONT", "META"):
        return obj
    mat = bpy.data.materials.get("_Outline")
    if mat is None:
        mat = bpy.data.materials.new("_Outline")
        mat.use_nodes = True
        p = mat.node_tree.nodes.get("Principled BSDF")
        p.inputs["Base Color"].default_value = (*color, 1)
        p.inputs["Roughness"].default_value = 1.0
        mat.use_backface_culling = True
    if obj.type == "META":
        return obj  # metaball tidak mendukung modifier; pakai warna kontras saja
    obj.data.materials.append(mat)
    sol = obj.modifiers.new("Outline", "SOLIDIFY")
    sol.thickness = thickness
    sol.offset = 1
    sol.use_flip_normals = True
    sol.material_offset = len(obj.data.materials) - 1
    return obj


def eyes(parent_loc, spacing=0.18, size=0.08, forward=(0, -1, 0), up=0.05, name="Eye"):
    """Sepasang mata kartun (putih + pupil + kilau) di depan titik kepala. forward = arah wajah menghadap."""
    fx, fy, fz = forward
    side = Vector((fy, -fx, 0)).normalized() if (fx or fy) else Vector((1, 0, 0))
    base = Vector(parent_loc) + Vector(forward) * 0.0 + Vector((0, 0, up))
    white = material((0.95, 0.95, 0.95), 0.3, name="EyeWhite")
    black = material((0.01, 0.01, 0.01), 0.2, name="Pupil")
    shine = material((1, 1, 1), 0.1, emission=(1, 1, 1), emission_strength=3, name="Shine")
    out = []
    for s in (-1, 1):
        c = base + side * (s * spacing / 2)
        w = prim("sphere", tuple(c), (size, size, size), mat=white, name=name)
        pupil = prim("sphere", tuple(c + Vector(forward) * size * 0.55), (size * 0.6,) * 3, mat=black, name=name + "P")
        hl = prim("sphere", tuple(c + Vector(forward) * size * 0.95 + Vector((0, 0, size * 0.3)) + side * size * 0.2), (size * 0.18,) * 3, mat=shine, name=name + "H")
        out += [w, pupil, hl]
    return out


def title(cam, text, frame=0, color="#ffd23f", y=0.28, width=0.82, distance=0.6, emission=0.6, extrude=0.06, duration=8):
    """Judul 3D yang SELALU terbaca dan tidak terpotong: menempel di depan kamera (ikut bergerak), diskalakan otomatis
    selebar `width` x lebar frame, di posisi vertikal y (-0.5 bawah .. 0.5 atas; 0.28 = sepertiga atas). Muncul dengan pop di frame."""
    sc = bpy.context.scene
    cd = cam.data
    aspect = sc.render.resolution_x / sc.render.resolution_y
    big = cd.sensor_width / cd.lens * distance  # ukuran sisi terpanjang frame pada jarak ini
    vis_w, vis_h = (big, big / aspect) if aspect >= 1 else (big * aspect, big)
    mat = material(hex_color(color), 0.35, emission=hex_color(color), emission_strength=emission, name="Title")
    t = text3d(text, (0, 0, 0), size=1.0, extrude=extrude, mat=mat, rotation=(0, 0, 0))
    bpy.context.view_layer.update()
    w, h = max(t.dimensions.x, 1e-3), max(t.dimensions.y, 1e-3)
    s = min(vis_w * width / w, vis_h * 0.16 / h)
    t.parent = cam
    t.location = (0, vis_h * y, -distance)
    t.rotation_euler = (0, 0, 0)
    t.scale = (s, s, s)
    pop_in(t, frame, duration, to_scale=(s, s, s))
    return t


# ---------------------------------------------------------------- maskot bersendi (v3)
# Karakter utuh yang bagian-bagiannya DIJAMIN menempel: lengan & kaki berputar pada sendi yang berada di dalam badan,
# kepala menancap di badan, telinga/mata/moncong/topi menancap di kepala. Claude cukup memilih warna & variasi.

_BODY = {"egg": (0.30, 0.26, 0.34), "round": (0.33, 0.30, 0.31), "tall": (0.26, 0.24, 0.42), "chubby": (0.38, 0.32, 0.32)}


def _col(c):
    return hex_color(c) if isinstance(c, str) else tuple(c)


def _o(x):
    """Terima Mascot di mana pun objek diminta (S.key, S.cut, S.pop_in, S.bob, S.group)."""
    return getattr(x, "root", x)


def _empty(name, parent, loc=(0, 0, 0)):
    e = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(e)
    e.parent = parent
    e.location = loc
    e.empty_display_size = 0.05
    return e


def _part(obj, parent, name):
    obj.parent = parent
    obj.name = name
    return obj


def _sph(parent, name, loc, size, mat):
    s = size if isinstance(size, (tuple, list)) else (size, size, size)
    return _part(prim("sphere", loc, s, mat=mat), parent, name)


def _ell(half, d):
    """Jarak dari pusat elipsoid (setengah-sumbu half) ke permukaannya searah vektor satuan d."""
    return 1 / math.sqrt(sum((c / h) ** 2 for c, h in zip(d, half)))


def _along(obj, axis):
    """Putar objek (sumbu lokal Z) agar searah vektor axis."""
    obj.rotation_euler = Vector((0, 0, 1)).rotation_difference(Vector(axis).normalized()).to_euler()


class Mascot:
    """Hasil S.mascot(). Pakai m sendiri di S.key/S.cut/S.pop_in/S.bob/S.group (otomatis memakai m.root).
    Animasi (frame relatif awal scene, panggil berurutan menurut waktu): idle, walk, hop, wave, cheer, point, look, turn, blink."""

    def __init__(self, name):
        self.name = name
        self.root = self.hips = self.neck = self.head = None
        self.joints = {}
        self.eye_pivots = []
        self.anchors = {}

    # --- posisi & aksesori
    def anchor(self, which="head"):
        """Titik dunia (Vector) dari: head, head_top, face, belly, back, hand_l, hand_r, feet. Untuk look_at kamera atau
        menaruh benda lalu m.attach(benda, ...)."""
        bpy.context.view_layer.update()
        e = self.anchors[which]
        return e.matrix_world.translation.copy()

    def attach(self, obj, to="head"):
        """Tempelkan benda buatan sendiri (mis. tas, bunga, sendok) ke head | body | hand_l | hand_r, posisi dunia tetap.
        Taruh dulu benda itu DI anchor yang sesuai (mis. m.anchor("hand_r")) agar menyentuh; yang melayang ditolak saat cek."""
        par = {"head": self.neck, "body": self.hips, "hand_l": self.anchors["hand_l"], "hand_r": self.anchors["hand_r"]}[to]
        bpy.context.view_layer.update()
        obj = _o(obj)
        mw = obj.matrix_world.copy()
        obj.parent = par
        obj.matrix_parent_inverse = par.matrix_world.inverted()
        obj.matrix_world = mw
        return obj

    # --- pose dasar
    def _rot(self, joint, frame, rot):
        key(self.joints[joint] if joint in self.joints else joint, frame, rotation=rot)

    def pose(self, frame, arm_l=None, arm_r=None, leg_l=None, leg_r=None, head=None):
        """Kunci rotasi sendi (derajat XYZ) pada frame. Lengan: Y = angkat ke samping (lihat raise), X negatif = ke depan."""
        for j, r in (("arm_l", arm_l), ("arm_r", arm_r), ("leg_l", leg_l), ("leg_r", leg_r)):
            if r is not None:
                self._rot(j, frame, r)
        if head is not None:
            key(self.neck, frame, rotation=head)

    @staticmethod
    def raise_(side, deg):
        """Rotasi angkat lengan ke samping sebesar deg (0 = turun, 125 = ke atas)."""
        return (0, deg if side == "r" else -deg, 0)

    def rest(self, frame):
        self.pose(frame, (0, 0, 0), (0, 0, 0), (0, 0, 0), (0, 0, 0))

    # --- aksi
    def idle(self, start, end, period=40):
        """Bernapas pelan + lengan berayun sedikit."""
        f, k = start, 0
        while f <= end:
            a = 4 if k % 2 else -4
            key(self.hips, f, scale=(1, 1, 1.03 if k % 2 else 1.0))
            self.pose(f, arm_l=self.raise_("l", 6 + a), arm_r=self.raise_("r", 6 - a))
            f += period // 2
            k += 1

    def wave(self, start, end, side="r"):
        """Melambai dengan tangan kanan ('r') atau kiri ('l')."""
        j = "arm_" + side
        self._rot(j, start, (0, 0, 0))
        f, k = start + 8, 0
        while f < end - 8:
            self._rot(j, f, self.raise_(side, 140 if k % 2 else 112))
            f += 6
            k += 1
        self._rot(j, max(f, start + 9), self.raise_(side, 125))
        self._rot(j, max(end, f + 8), (0, 0, 0))

    def cheer(self, frame, duration=24):
        """Dua tangan ke atas sambil melompat."""
        self.pose(frame, arm_l=(0, 0, 0), arm_r=(0, 0, 0))
        self.pose(frame + 6, arm_l=self.raise_("l", 150), arm_r=self.raise_("r", 150))
        self.hop(frame + 2, 0.25, 16)
        self.pose(frame + duration, arm_l=(0, 0, 0), arm_r=(0, 0, 0))

    def point(self, start, end, side="r"):
        """Menunjuk ke depan-samping (mis. ke angka/benda)."""
        j = "arm_" + side
        self._rot(j, start, (0, 0, 0))
        self._rot(j, start + 8, (-70, 50 if side == "r" else -50, 0))
        self._rot(j, end - 8, (-70, 50 if side == "r" else -50, 0))
        self._rot(j, end, (0, 0, 0))

    def hop(self, frame, height=0.35, duration=16):
        """Melompat di tempat (tinggi dalam meter) dengan squash saat mendarat."""
        z0 = self.root.location.z
        loc = tuple(self.root.location)
        key(self.root, frame, location=loc)
        key(self.root, frame + duration // 2, location=(loc[0], loc[1], z0 + height))
        key(self.root, frame + duration, location=loc)
        key(self.hips, frame + duration, scale=(1.12, 1.12, 0.85))
        key(self.hips, frame + duration + 6, scale=(1, 1, 1))

    def walk(self, start, end, to, step=14, face=True):
        """Berjalan dari posisi sekarang ke to=(x, y) antara frame start..end: kaki & lengan berayun, badan naik-turun.
        face=True memutar badan ke arah jalan dulu (putar balik ke kamera dengan m.turn)."""
        x0, y0, z0 = self.root.location
        dx, dy = to[0] - x0, to[1] - y0
        if face and (dx or dy):
            self.turn(start, math.degrees(math.atan2(dx, -dy)), 6)
        key(self.root, start, location=(x0, y0, z0), interpolation="LINEAR")
        key(self.root, end, location=(to[0], to[1], z0), interpolation="LINEAR")
        f, k = start, 0
        while f <= end:
            s = 25 if k % 2 else -25
            self.pose(f, leg_l=(s, 0, 0), leg_r=(-s, 0, 0), arm_l=(-s * 0.8, 0, 0), arm_r=(s * 0.8, 0, 0))
            key(self.hips, f, location=(0, 0, 0.0))
            key(self.hips, f + step // 4, location=(0, 0, 0.03))
            f += step // 2
            k += 1
        self.pose(end + 4, (0, 0, 0), (0, 0, 0), (0, 0, 0), (0, 0, 0))
        key(self.hips, end + 4, location=(0, 0, 0))

    def look(self, frame, yaw=0, tilt=0, duration=8):
        """Tolehkan kepala: yaw derajat (+ = ke kiri layar), tilt derajat (+ = mendongak)."""
        cur = tuple(math.degrees(a) for a in self.neck.rotation_euler)
        key(self.neck, frame, rotation=cur)
        key(self.neck, frame + duration, rotation=(tilt, 0, yaw))

    def turn(self, frame, heading=0, duration=10):
        """Putar seluruh badan; heading 0 = menghadap -Y (kamera default), 90 = menghadap +X."""
        cur = tuple(math.degrees(a) for a in self.root.rotation_euler)
        key(self.root, frame, rotation=cur)
        key(self.root, frame + duration, rotation=(0, 0, heading))

    def blink(self, frame):
        for e in self.eye_pivots:
            key(e, frame, scale=(1, 1, 1))
            key(e, frame + 3, scale=(1, 1, 0.1))
            key(e, frame + 6, scale=(1, 1, 1))


def mascot(name="Mascot", location=(0, 0, 0), height=1.2, heading=0, color="#c98a4b", belly="#f3e3c8", limbs=None,
           body="egg", head_size=1.0, head_color=None, ears="round", ear_inner="#f2a7a0", snout="muzzle", snout_color=None,
           nose="#2a1a12", eyes="cute", cheeks=True, tail="none", hat="none", hat_color="#e3c48f", outline_ink=False):
    """Maskot kartun 3D lengkap yang SELALU menyatu (badan, kepala, lengan, kaki bersendi). Berdiri di location (kaki di z),
    menghadap -Y (kamera) kecuali heading. height = tinggi sampai ubun-ubun dalam meter (telinga/topi di atasnya).
    body: egg | round | tall | chubby. ears: round (beruang/tikus) | pointy (kucing/rubah) | long (kelinci) | none.
    snout: muzzle (moncong hewan) | beak (paruh burung) | none (manusia/robot). eyes: cute | dot. tail: none | round | long.
    hat: none | safari | cap | party (safari/cap menyembunyikan telinga). belly=None untuk tanpa perut. limbs = warna lengan/kaki (default = color).
    head_color = warna kepala (default = color). Manusia: ears="none", snout="none", color = warna baju,
    limbs = head_color = warna kulit, belly=None. Kembalikan Mascot (lihat metodenya)."""
    m = Mascot(name)
    bw, bd, bh = _BODY.get(body, _BODY["egg"])
    rh = 0.27 * head_size
    bz = bh + 0.14
    hz = bz + bh + rh * 0.55
    unit = height / (hz + rh)
    c_body = material(_col(color), 0.55, name=name + "Body")
    c_limb = material(_col(limbs), 0.55, name=name + "Limb") if limbs else c_body
    dark = material(_col(nose), 0.35, name=name + "Dark")

    root = _empty(name, None, location)
    root.scale = (unit, unit, unit)
    root.rotation_euler = (0, 0, math.radians(heading))
    root["studio_mascot"] = name
    hips = _empty(name + ".hips", root)
    m.root, m.hips = root, hips

    _sph(hips, name + ".body", (0, 0, bz), (bw, bd, bh), c_body)
    if belly:
        _sph(hips, name + ".belly", (0, -bd * 0.62, bz - bh * 0.1), (bw * 0.62, bd * 0.45, bh * 0.68), material(_col(belly), 0.6, name=name + "Belly"))
    if tail == "round":
        _sph(hips, name + ".tail", (0, bd * 0.95, bz - bh * 0.4), 0.09, c_body)
    elif tail == "long":
        _part(tube([(0, bd * 0.5, bz - bh * 0.45), (0, bd + 0.16, bz - bh * 0.35), (0, bd + 0.24, bz + 0.02)], 0.05, c_body,
                   taper=(0.05, 0.025)), hips, name + ".tail")
    m.anchors["belly"] = _empty(name + ".a_belly", hips, (0, -bd * 1.1, bz - bh * 0.1))
    m.anchors["back"] = _empty(name + ".a_back", hips, (0, bd * 1.05, bz + bh * 0.2))
    m.anchors["feet"] = _empty(name + ".a_feet", root, (0, 0, 0))

    for side, sx in (("l", 1), ("r", -1)):  # kiri karakter = +X (karakter menghadap -Y)
        sh = _empty(f"{name}.arm_{side}", hips, (sx * bw * 0.68, 0, bz + bh * 0.35))
        tip = (sx * 0.17, -0.03, -0.20)
        _part(tube([(0, 0, 0), (sx * 0.12, -0.01, -0.06), tip], 0.055, c_limb), sh, f"{name}.arm_{side}.limb")
        _sph(sh, f"{name}.hand_{side}", tip, 0.068, c_limb)
        m.anchors["hand_" + side] = _empty(f"{name}.a_hand_{side}", sh, (sx * 0.19, -0.05, -0.24))
        hp = _empty(f"{name}.leg_{side}", hips, (sx * bw * 0.45, 0, bz - bh * 0.6))
        down = bz - bh * 0.6 - 0.055
        _part(tube([(0, 0, 0), (0, 0, -down)], 0.06, c_limb, smooth=False), hp, f"{name}.leg_{side}.limb")
        _sph(hp, f"{name}.foot_{side}", (0, -0.04, -down), (0.085, 0.12, 0.055), c_limb)
        m.joints["arm_" + side], m.joints["leg_" + side] = sh, hp

    neck = _empty(name + ".neck", hips, (0, 0, bz + bh * 0.8))
    m.neck = neck
    hc = Vector((0, 0, hz - (bz + bh * 0.8)))  # pusat kepala relatif leher
    c_head = material(_col(head_color), 0.55, name=name + "Head") if head_color else c_body
    m.head = _sph(neck, name + ".head", tuple(hc), (rh * 1.05, rh * 0.95, rh), c_head)
    m.anchors["head"] = _empty(name + ".a_head", neck, tuple(hc))
    m.anchors["head_top"] = _empty(name + ".a_top", neck, tuple(hc + Vector((0, 0, rh))))
    m.anchors["face"] = _empty(name + ".a_face", neck, tuple(hc + Vector((0, -rh, 0))))

    # mata
    white = material((0.96, 0.96, 0.96), 0.3, name=name + "EyeW")
    shine = material((1, 1, 1), 0.1, emission=(1, 1, 1), emission_strength=3, name=name + "Shine")
    for sx in (1, -1):
        d = Vector((sx * 0.36, -0.92, 0.18 if snout != "none" else 0.05)).normalized()
        piv = _empty(f"{name}.eye{sx}", neck, tuple(hc + d * rh * 0.86))
        m.eye_pivots.append(piv)
        if eyes == "dot":
            _sph(piv, f"{name}.pupil{sx}", tuple(d * rh * 0.06), rh * 0.1, dark)
            _sph(piv, f"{name}.shine{sx}", tuple(d * rh * 0.14 + Vector((sx * -0.02, 0, 0.04)) * rh), rh * 0.03, shine)
        else:
            _sph(piv, f"{name}.eyeW{sx}", (0, 0, 0), rh * 0.19, white)
            _sph(piv, f"{name}.pupil{sx}", tuple(d * rh * 0.12), rh * 0.115, dark)
            _sph(piv, f"{name}.shine{sx}", tuple(d * rh * 0.2 + Vector((sx * -0.03, 0, 0.05)) * rh), rh * 0.04, shine)
    if cheeks:
        blush = material(_col("#f28b82"), 0.6, name=name + "Blush")
        for sx in (1, -1):
            d = Vector((sx * 0.62, -0.74, -0.22)).normalized()
            _sph(neck, f"{name}.cheek{sx}", tuple(hc + d * rh * 0.9), (rh * 0.13, rh * 0.06, rh * 0.09), blush)

    # moncong / paruh
    if snout == "muzzle":
        sc = material(_col(snout_color or belly or "#f3e3c8"), 0.6, name=name + "Snout")
        _sph(neck, name + ".snout", tuple(hc + Vector((0, -rh * 0.8, -rh * 0.28))), (rh * 0.36, rh * 0.24, rh * 0.25), sc)
        _sph(neck, name + ".nose", tuple(hc + Vector((0, -rh * 1.03, -rh * 0.16))), (rh * 0.11, rh * 0.08, rh * 0.08), dark)
    elif snout == "beak":
        bc = material(_col(snout_color or "#f5a623"), 0.45, name=name + "Beak")
        bk = _part(prim("cone", tuple(hc + Vector((0, -rh * 1.0, -rh * 0.15))), (rh * 0.2, rh * 0.14, rh * 0.25), mat=bc), neck, name + ".beak")
        _along(bk, (0, -1, -0.15))
    elif snout == "none":
        pts = []
        for k in range(7):  # senyum melengkung di permukaan wajah
            t = -1 + k / 3
            d = Vector((t * 0.28, -0.95, -0.3 - 0.13 * (1 - t * t))).normalized()
            pts.append(tuple(hc + d * _ell((rh * 1.05, rh * 0.95, rh), d)))
        _part(tube(pts, rh * 0.035, dark), neck, name + ".mouth")

    # telinga
    inner = material(_col(ear_inner), 0.6, name=name + "EarIn")
    if hat in ("safari", "cap"):
        ears = "none"  # telinga akan menembus topi
    for sx in (1, -1):
        if ears == "round":
            d = Vector((sx * 0.62, 0.05, 0.78)).normalized()
            c = hc + d * rh * 0.92
            e = _sph(neck, f"{name}.ear{sx}", tuple(c), (rh * 0.3, rh * 0.16, rh * 0.3), c_head)
            _sph(neck, f"{name}.earIn{sx}", tuple(c + Vector((0, -rh * 0.1, 0))), (rh * 0.18, rh * 0.08, rh * 0.18), inner)
        elif ears == "pointy":
            d = Vector((sx * 0.55, 0.0, 0.83)).normalized()
            base = hc + d * rh * 0.8
            h = rh * 0.62
            e = _part(prim("cone", tuple(base + d * h * 0.5), (rh * 0.27, rh * 0.15, h / 2), mat=c_head), neck, f"{name}.ear{sx}")
            _along(e, d)
            ei = _part(prim("cone", tuple(base + d * h * 0.42 + Vector((0, -rh * 0.08, 0))), (rh * 0.16, rh * 0.06, h * 0.38), mat=inner), neck, f"{name}.earIn{sx}")
            _along(ei, d)
        elif ears == "long":
            d = Vector((sx * 0.3, 0.05, 0.95)).normalized()
            base = hc + d * rh * 0.75
            e = _sph(neck, f"{name}.ear{sx}", tuple(base + d * rh * 0.55), (rh * 0.17, rh * 0.1, rh * 0.62), c_head)
            _along(e, d)
            ei = _sph(neck, f"{name}.earIn{sx}", tuple(base + d * rh * 0.6 + Vector((0, -rh * 0.06, 0))), (rh * 0.1, rh * 0.05, rh * 0.48), inner)
            _along(ei, d)

    # topi
    hcol = material(_col(hat_color), 0.6, name=name + "Hat")
    top = hc + Vector((0, 0, rh * 0.62))
    if hat == "safari":
        p = [(0, 0), (1.25, 0), (1.25, 0.05), (0.88, 0.08), (0.84, 0.48), (0.55, 0.62), (0, 0.64)]
        _part(lathe([(r * rh, z * rh) for r, z in p], hcol, location=tuple(top)), neck, name + ".hat")
    elif hat == "cap":
        rc = rh * 0.98
        p = [(rc * math.cos(math.radians(a)), rc * math.sin(math.radians(a))) for a in range(0, 91, 10)]
        _part(lathe([(rc * 1.0, 0)] + p[1:] + [(0, rc)], hcol, location=tuple(hc + Vector((0, 0, rh * 0.3)))), neck, name + ".hat")
        _sph(neck, name + ".visor", tuple(hc + Vector((0, -rh * 0.9, rh * 0.36))), (rh * 0.55, rh * 0.42, rh * 0.04), hcol)
    elif hat == "party":
        pc = _part(prim("cone", tuple(hc + Vector((0, 0, rh * 1.25))), (rh * 0.38, rh * 0.38, rh * 0.5), mat=hcol), neck, name + ".hat")
        _sph(neck, name + ".pompom", tuple(hc + Vector((0, 0, rh * 1.78))), rh * 0.1, material((1, 1, 1), 0.7, name=name + "Pom"))

    if outline_ink:
        for o in _descendants(root):
            if o.type == "MESH":
                outline(o, 0.012)
    return m


# Maskot tetap Studio (pemandu di setiap video 3D). Desain dikunci di sini agar sama persis di semua video:
# robot putih bersendi: kepala helm dengan visor gelap & mata biru menyala, "telinga" oranye + antena, badan putih
# dengan kerah oranye dan panel dada biru berlampu, lengan/kaki bersegmen dengan sendi abu gelap.
HOST_NAME = "Robo"


def _rbox(parent, name, loc, half, mat, r=0.03):
    """Kotak membulat (ukuran setengah = half) yang tetap rapi walau tidak kubus."""
    bpy.ops.mesh.primitive_cube_add(size=2)
    o = bpy.context.active_object
    for v in o.data.vertices:
        v.co = (v.co.x * half[0], v.co.y * half[1], v.co.z * half[2])
    o.location = loc
    bv = o.modifiers.new("Bevel", "BEVEL")
    bv.width = min(r, *[h * 0.98 for h in half])
    bv.segments = 6
    bv.harden_normals = True
    bpy.ops.object.shade_smooth()
    _apply_mat(o, mat)
    return _part(o, parent, name)


def _capsule(parent, name, top, bottom, radius, mat, x=0.0, y=0.0):
    """Kapsul tegak dari z=top ke z=bottom (bottom < top) untuk lengan/kaki."""
    c0, c1 = top - radius, bottom + radius
    prof = [(radius * math.sin(math.radians(a)), c1 - radius * math.cos(math.radians(a))) for a in range(0, 91, 15)]
    prof += [(radius * math.sin(math.radians(a)), c0 - radius * math.cos(math.radians(a))) for a in range(90, 181, 15)]
    o = lathe(prof, mat, name=name, location=(x, y, 0), segments=40)
    return _part(o, parent, name)


def _robot(name, location, height, heading):
    m = Mascot(name)
    white = material(_col("#f3f5f8"), 0.32, name=name + "White")
    dark = material(_col("#2c3546"), 0.45, name=name + "Dark")
    visor = material(_col("#141b2b"), 0.12, name=name + "Visor")
    orange = material(_col("#f5a524"), 0.4, name=name + "Orange")
    blue = material(_col("#3d7bd9"), 0.35, name=name + "Blue")
    glow = material(_col("#1fa2ff"), 0.2, emission=_col("#1f9bff"), emission_strength=1.2, name=name + "Glow")

    HIP, TORSO_Z, TOP = 0.40, 0.60, 0.74       # pinggul, pusat badan, puncak badan
    hc_z, hr = 0.95, (0.225, 0.19, 0.18)    # pusat & setengah ukuran kepala
    unit = height / (hc_z + hr[2])

    root = _empty(name, None, location)
    root.scale = (unit, unit, unit)
    root.rotation_euler = (0, 0, math.radians(heading))
    root["studio_mascot"] = name
    hips = _empty(name + ".hips", root)
    m.root, m.hips = root, hips

    # badan
    _rbox(hips, name + ".body", (0, 0, TORSO_Z), (0.15, 0.11, 0.135), white, 0.07)
    _rbox(hips, name + ".collar", (0, 0, TOP - 0.01), (0.115, 0.085, 0.022), orange, 0.02)
    _rbox(hips, name + ".chest", (0, -0.1, TORSO_Z + 0.005), (0.07, 0.03, 0.075), blue, 0.025)
    lamp = _part(prim("cylinder", (0, -0.128, TORSO_Z + 0.015), (0.042, 0.042, 0.012), (90, 0, 0), mat=glow), hips, name + ".chest_light")
    lamp.name = name + ".chest_light"
    _rbox(hips, name + ".belt", (0, 0, 0.475), (0.135, 0.1, 0.022), dark, 0.02)
    _rbox(hips, name + ".buckle", (0, -0.1, 0.475), (0.04, 0.015, 0.018), orange, 0.01)
    _rbox(hips, name + ".pelvis", (0, 0, 0.42), (0.12, 0.09, 0.05), white, 0.04)
    m.anchors["belly"] = _empty(name + ".a_belly", hips, (0, -0.16, TORSO_Z))
    m.anchors["back"] = _empty(name + ".a_back", hips, (0, 0.14, TORSO_Z + 0.03))
    m.anchors["feet"] = _empty(name + ".a_feet", root, (0, 0, 0))

    for side, sx in (("l", 1), ("r", -1)):  # kiri karakter = +X (karakter menghadap -Y)
        sh = _empty(f"{name}.arm_{side}", hips, (sx * 0.19, 0, TOP - 0.06))
        _sph(sh, f"{name}.shoulder_{side}", (0, 0, 0), 0.062, orange if side == "l" else blue)
        _capsule(sh, f"{name}.upper_{side}", -0.02, -0.15, 0.04, white)
        _sph(sh, f"{name}.elbow_{side}", (0, 0, -0.155), 0.04, dark)
        _capsule(sh, f"{name}.fore_{side}", -0.15, -0.285, 0.046, white)
        _part(prim("cylinder", (0, 0, -0.265), (0.05, 0.05, 0.014), mat=orange), sh, f"{name}.cuff_{side}")
        _sph(sh, f"{name}.hand_{side}", (0, -0.005, -0.315), (0.042, 0.03, 0.05), dark)
        _sph(sh, f"{name}.thumb_{side}", (-sx * 0.03, -0.022, -0.3), (0.016, 0.016, 0.026), dark)
        m.anchors["hand_" + side] = _empty(f"{name}.a_hand_{side}", sh, (0, -0.03, -0.33))

        hp = _empty(f"{name}.leg_{side}", hips, (sx * 0.068, 0, HIP))
        _capsule(hp, f"{name}.thigh_{side}", 0.02, -0.15, 0.048, white)
        _sph(hp, f"{name}.knee_{side}", (0, -0.005, -0.165), 0.045, dark)
        _capsule(hp, f"{name}.shin_{side}", -0.15, -0.33, 0.052, white)
        _rbox(hp, f"{name}.boot_{side}", (0, -0.025, -HIP + 0.05), (0.062, 0.095, 0.045), white, 0.035)
        _rbox(hp, f"{name}.sole_{side}", (0, -0.025, -HIP + 0.012), (0.066, 0.1, 0.014), dark, 0.012)
        m.joints["arm_" + side], m.joints["leg_" + side] = sh, hp

    # leher & kepala
    neck = _empty(name + ".neck", hips, (0, 0, TOP))
    m.neck = neck
    _part(prim("cylinder", (0, 0, 0.03), (0.05, 0.05, 0.045), mat=dark), neck, name + ".neckpipe")
    hc = Vector((0, 0, hc_z - TOP))
    m.head = _rbox(neck, name + ".head", tuple(hc), hr, white, 0.12)
    _rbox(neck, name + ".visor", tuple(hc + Vector((0, -0.172, 0.028))), (0.165, 0.03, 0.085), visor, 0.06)
    for sx in (1, -1):
        piv = _empty(f"{name}.eye{sx}", neck, tuple(hc + Vector((sx * 0.065, -0.204, 0.032))))
        m.eye_pivots.append(piv)
        _sph(piv, f"{name}.eyeglow{sx}", (0, 0, 0), (0.032, 0.012, 0.044), glow)
        # telinga oranye + antena biru
        _part(prim("cylinder", tuple(hc + Vector((sx * 0.225, 0, 0.0))), (0.062, 0.062, 0.028), (0, 90, 0), mat=orange),
              neck, f"{name}.ear{sx}")
        _part(prim("cylinder", tuple(hc + Vector((sx * 0.252, 0, 0.0))), (0.035, 0.035, 0.012), (0, 90, 0), mat=white),
              neck, f"{name}.earcap{sx}")
        _part(tube([tuple(hc + Vector((sx * 0.235, 0, 0.03))), tuple(hc + Vector((sx * 0.24, 0, 0.29)))], 0.009, dark, smooth=False),
              neck, f"{name}.antenna{sx}")
        _sph(neck, f"{name}.antenna_ball{sx}", tuple(hc + Vector((sx * 0.24, 0, 0.305))), 0.026, glow)
    pts = []
    for k in range(7):  # senyum di bawah visor
        t = -1 + k / 3
        pts.append(tuple(hc + Vector((t * 0.05, -0.176, -0.1 - 0.018 * (1 - t * t)))))
    _part(tube(pts, 0.007, dark), neck, name + ".mouth")
    m.anchors["head"] = _empty(name + ".a_head", neck, tuple(hc))
    m.anchors["head_top"] = _empty(name + ".a_top", neck, tuple(hc + Vector((0, 0, hr[2]))))
    m.anchors["face"] = _empty(name + ".a_face", neck, tuple(hc + Vector((0, -0.215, 0))))
    return m


def _cat(name, location, height, heading):
    """Kucing oranye "Oyen": kepala besar chibi, mata besar berkilau, mulut terbuka tersenyum, loreng, kumis,
    kalung merah dengan lonceng emas, ekor melengkung. API sama dengan Mascot (idle, walk, wave, point, ...)."""
    m = Mascot(name)
    orange = material(_col("#f39a3d"), 0.6, name=name + "Fur")
    stripe = material(_col("#d06a1c"), 0.6, name=name + "Stripe")
    cream = material(_col("#fff1dc"), 0.65, name=name + "Cream")
    pink = material(_col("#f7a1ad"), 0.5, name=name + "Pink")
    dark = material(_col("#2a1d24"), 0.35, name=name + "Dark")
    white = material(_col("#ffffff"), 0.25, name=name + "White")
    iris = material(_col("#56b36b"), 0.3, name=name + "Iris")
    shine = material((1, 1, 1), 0.1, emission=(1, 1, 1), emission_strength=2.5, name=name + "Shine")
    red = material(_col("#d8343a"), 0.45, name=name + "Collar")
    gold = material(_col("#f2c14e"), 0.25, metallic=0.8, name=name + "Gold")
    mouth_m = material(_col("#8c2a3c"), 0.5, name=name + "Mouth")
    blush = material(_col("#f47c95"), 0.6, name=name + "Blush")

    BZ, BODY = 0.29, (0.17, 0.15, 0.2)        # badan
    NECK = 0.47                               # leher (pivot kepala)
    hc = Vector((0, 0, 0.23))                 # pusat kepala relatif leher
    H = (0.3, 0.26, 0.25)                     # setengah ukuran kepala
    unit = height / (NECK + hc.z + H[2])

    root = _empty(name, None, location)
    root.scale = (unit, unit, unit)
    root.rotation_euler = (0, 0, math.radians(heading))
    root["studio_mascot"] = name
    hips = _empty(name + ".hips", root)
    m.root, m.hips = root, hips

    def on_head(d, inset=0.0):
        d = Vector(d).normalized()
        return hc + d * (_ell(H, d) - inset)

    _sph(hips, name + ".body", (0, 0, BZ), BODY, orange)
    _sph(hips, name + ".belly", (0, -0.085, BZ - 0.02), (0.11, 0.08, 0.15), cream)
    for k, z in enumerate((0.34, 0.27)):
        for sx in (1, -1):
            st = _sph(hips, f"{name}.bstripe{k}{sx}", (sx * 0.15, 0.03, BZ + z - 0.29), (0.035, 0.07, 0.016), stripe)
            st.rotation_euler = (0, math.radians(sx * 25), 0)
    _part(tube([(0, 0.12, 0.17), (0.05, 0.26, 0.2), (0.12, 0.3, 0.38), (0.1, 0.24, 0.52)], 0.04, orange,
               taper=(0.045, 0.03)), hips, name + ".tail")
    _sph(hips, name + ".tailtip", (0.1, 0.24, 0.53), 0.034, stripe)
    m.anchors["belly"] = _empty(name + ".a_belly", hips, (0, -0.17, BZ))
    m.anchors["back"] = _empty(name + ".a_back", hips, (0, 0.16, BZ + 0.05))
    m.anchors["feet"] = _empty(name + ".a_feet", root, (0, 0, 0))

    for side, sx in (("l", 1), ("r", -1)):
        sh = _empty(f"{name}.arm_{side}", hips, (sx * 0.13, -0.02, 0.4))
        _capsule(sh, f"{name}.arm_{side}.limb", 0.04, -0.17, 0.045, orange)
        _sph(sh, f"{name}.paw_{side}", (0, -0.01, -0.18), (0.052, 0.05, 0.045), cream)
        m.anchors["hand_" + side] = _empty(f"{name}.a_hand_{side}", sh, (0, -0.04, -0.2))
        hp = _empty(f"{name}.leg_{side}", hips, (sx * 0.085, 0, 0.17))
        _capsule(hp, f"{name}.leg_{side}.limb", 0.05, -0.13, 0.06, orange)
        _sph(hp, f"{name}.foot_{side}", (0, -0.04, -0.14), (0.07, 0.09, 0.04), cream)
        m.joints["arm_" + side], m.joints["leg_" + side] = sh, hp

    neck = _empty(name + ".neck", hips, (0, 0, NECK))
    m.neck = neck
    _part(prim("torus", (0, 0, 0.0), (0.135, 0.12, 0.09), mat=red), neck, name + ".collar")
    _sph(neck, name + ".bell", (0, -0.13, -0.045), 0.038, gold)
    m.head = _sph(neck, name + ".head", tuple(hc), H, orange)
    _sph(neck, name + ".jowl", tuple(hc + Vector((0, -0.01, -0.07))), (0.31, 0.24, 0.16), orange)
    for sx in (1, -1):  # dua pipi moncong khas kucing
        _sph(neck, f"{name}.muzzle{sx}", tuple(on_head((sx * 0.2, -1, -0.5), 0.035)), (0.08, 0.06, 0.065), cream)
    # loreng dahi: menempel datar di permukaan kepala
    for k, x in enumerate((-0.5, 0, 0.5)):
        d = Vector((x * 0.32, -0.62, 0.78)).normalized()
        st = _sph(neck, f"{name}.stripe{k}", tuple(on_head(d, 0.012)), (0.022, 0.05, 0.018), stripe)
        st.rotation_euler = Vector((0, 0, 1)).rotation_difference(d).to_euler()
    # telinga runcing
    for sx in (1, -1):
        d = Vector((sx * 0.62, 0.0, 0.79)).normalized()
        base = on_head(d, 0.05)
        h = 0.2
        e = _part(prim("cone", tuple(base + d * h * 0.5), (0.1, 0.06, h / 2), mat=orange), neck, f"{name}.ear{sx}")
        _along(e, d)
        ei = _part(prim("cone", tuple(base + d * h * 0.42 + Vector((0, -0.03, 0))), (0.06, 0.025, h * 0.36), mat=pink),
                   neck, f"{name}.earIn{sx}")
        _along(ei, d)
    # mata besar
    for sx in (1, -1):
        d = Vector((sx * 0.4, -0.88, 0.1)).normalized()
        piv = _empty(f"{name}.eye{sx}", neck, tuple(on_head(d, 0.02)))
        m.eye_pivots.append(piv)
        fwd = d * 0.025
        _sph(piv, f"{name}.eyeW{sx}", (0, 0, 0), (0.085, 0.04, 0.095), white)
        _sph(piv, f"{name}.iris{sx}", tuple(fwd), (0.066, 0.035, 0.076), iris)
        _sph(piv, f"{name}.pupil{sx}", tuple(fwd * 1.5), (0.042, 0.03, 0.05), dark)
        _sph(piv, f"{name}.shine{sx}", tuple(fwd * 2.0 + Vector((-sx * 0.018, 0, 0.03))), 0.019, shine)
        _sph(piv, f"{name}.shine2{sx}", tuple(fwd * 1.9 + Vector((sx * 0.02, 0, -0.03))), 0.009, shine)
        cd = Vector((sx * 0.62, -0.7, -0.3)).normalized()
        _sph(neck, f"{name}.cheek{sx}", tuple(on_head(cd, 0.01)), (0.05, 0.02, 0.03), blush)
        for k, (dz, ang) in enumerate(((0.0, 8), (-0.025, -4), (-0.05, -16))):
            p0 = on_head(Vector((sx * 0.45, -0.85, -0.38 + dz)), 0.03)
            p1 = p0 + Vector((sx * 0.17, -0.02, math.sin(math.radians(ang)) * 0.17))
            _part(tube([tuple(p0), tuple(p1)], 0.0045, dark, smooth=False), neck, f"{name}.whisker{sx}{k}")
    # hidung, senyum "w" di atas pipi moncong, mulut terbuka di bawahnya (semua menancap di permukaan wajah)
    _sph(neck, name + ".nose", tuple(on_head((0, -1, -0.36), -0.005)), (0.03, 0.02, 0.02), pink)
    # mulut terbuka tersenyum: setengah lingkaran tertanam rata di wajah, lidah di dalamnya
    mo = on_head((0, -1, -0.6), -0.028)
    mouth = _sph(neck, name + ".mouth", tuple(mo), (0.066, 0.022, 0.046), mouth_m)
    mouth.rotation_euler = (math.radians(-28), 0, 0)
    tg = _sph(neck, name + ".tongue", tuple(mo + Vector((0, -0.014, -0.028))), (0.038, 0.012, 0.02), pink)
    tg.rotation_euler = (math.radians(-28), 0, 0)
    m.anchors["head"] = _empty(name + ".a_head", neck, tuple(hc))
    m.anchors["head_top"] = _empty(name + ".a_top", neck, tuple(hc + Vector((0, 0, H[2]))))
    m.anchors["face"] = _empty(name + ".a_face", neck, tuple(hc + Vector((0, -H[1] - 0.04, 0))))
    return m


class Human(Mascot):
    """Manusia proporsional dari S.human(): sama dengan Mascot, plus siku & lutut yang menekuk saat berjalan."""

    def idle(self, start, end, period=48):
        f, k = start, 0
        while f <= end:
            a = 2 if k % 2 else -2
            key(self.hips, f, scale=(1, 1, 1.006 if k % 2 else 1.0))
            self.pose(f, arm_l=self.raise_("l", 5 + a), arm_r=self.raise_("r", 5 - a))
            f += period // 2
            k += 1

    def walk(self, start, end, to, step=18, face=True):
        x0, y0, z0 = self.root.location
        dx, dy = to[0] - x0, to[1] - y0
        if face and (dx or dy):
            self.turn(start, math.degrees(math.atan2(dx, -dy)), 6)
        key(self.root, start, location=(x0, y0, z0), interpolation="LINEAR")
        key(self.root, end, location=(to[0], to[1], z0), interpolation="LINEAR")
        f, k = start, 0
        while f <= end:
            s = 24 if k % 2 else -24
            self.pose(f, leg_l=(s, 0, 0), leg_r=(-s, 0, 0), arm_l=(-s * 0.7, 0, 0), arm_r=(s * 0.7, 0, 0))
            # kaki yang di belakang menekuk lutut, lengan yang ke depan menekuk siku
            key(self.joints["knee_l"], f, rotation=(32 if s > 0 else 4, 0, 0))
            key(self.joints["knee_r"], f, rotation=(32 if s < 0 else 4, 0, 0))
            key(self.joints["elbow_l"], f, rotation=(-28 if s > 0 else -8, 0, 0))
            key(self.joints["elbow_r"], f, rotation=(-28 if s < 0 else -8, 0, 0))
            key(self.hips, f, location=(0, 0, 0.0))
            key(self.hips, f + step // 4, location=(0, 0, 0.02))
            f += step // 2
            k += 1
        self.pose(end + 4, (0, 0, 0), (0, 0, 0), (0, 0, 0), (0, 0, 0))
        for j, r in (("knee_l", 0), ("knee_r", 0), ("elbow_l", -8), ("elbow_r", -8)):
            key(self.joints[j], end + 4, rotation=(r, 0, 0))
        key(self.hips, end + 4, location=(0, 0, 0))


def _cap_hair(parent, name, center, half, mat, front_z, back_z):
    """Rambut berupa tudung elipsoid yang dipotong miring: batas depan di dahi (front_z), belakang lebih rendah."""
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24)
    o = bpy.context.active_object
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(o.data)
    kill = []
    for v in bm.verts:
        t = (v.co.y + 1) / 2  # 0 = depan (-Y), 1 = belakang
        if v.co.z < front_z + (back_z - front_z) * t:
            kill.append(v)
    bmesh.ops.delete(bm, geom=kill, context="VERTS")
    bm.to_mesh(o.data)
    bm.free()
    sol = o.modifiers.new("Tebal", "SOLIDIFY")
    sol.thickness = 0.04
    o.scale = half
    o.location = center
    bpy.ops.object.shade_smooth()
    _apply_mat(o, mat)
    return _part(o, parent, name)


def human(name="Person", location=(0, 0, 0), height=1.75, heading=0, outfit="casual", body="male",
          skin="#e3b48f", hair="#2b1d14", hair_style=None, shirt="#3f7cc9", pants="#2f3542", shoes="#2a2a2a", mono=None):
    """Manusia berproporsi dewasa (±7 kepala): kepala oval dengan wajah sederhana (mata, alis, hidung, mulut, telinga),
    leher, badan berbentuk (bahu, pinggang, pinggul), lengan atas + lengan bawah dengan siku, tangan, paha + betis
    dengan lutut, sepatu. outfit: casual (kaus lengan pendek) | formal (kemeja/jas lengan panjang) | lab (jas lab putih)
    | worker (seragam + helm proyek) | astronaut (baju antariksa putih menggembung, helm berkaca emas, ransel, sarung
    tangan, sepatu bot; wajah tertutup) | robe (jubah/gaun panjang sampai mata kaki). body: male | female.
    hair_style: short | long | bun | bald (bawaan: short/long). mono=hex: seluruh tubuh satu bahan (PATUNG batu/perunggu/
    emas, mis. "#6fa595" patung tembaga hijau); pose dengan m.pose lalu tempel benda (obor, buku, pedang) ke tangan.
    Aksi & anchor sama dengan S.mascot (walk menekuk lutut & siku)."""
    m = Human(name)
    fem = body == "female"
    astro = outfit == "astronaut"
    hair_style = hair_style or ("long" if fem else "short")

    def M(c, r=0.6, suffix="", **kw):
        return material(_col(c), r, name=name + suffix, **kw)

    if mono:
        _stone = material(_col(mono), 0.72, name=name + "Statue")

        def M(c, r=0.6, suffix="", **kw):  # noqa: F811 - patung: semua bagian satu bahan
            return _stone

    skin_m = M(skin, 0.5, "Skin")
    if astro:
        top = pnt = M("#f1f1ec", 0.75, "Suit")
        shoe_m = M("#cfd0cc", 0.6, "Boot")
        hand_m = M("#e9e9e3", 0.6, "Glove")
    else:
        default_top = {"lab": "#f6f7f9", "worker": "#f08a24", "formal": "#2f3a4d"}.get(outfit, shirt)
        top = M(shirt if outfit == "casual" or shirt != "#3f7cc9" else default_top, 0.65, "Top")
        pnt = M(pants, 0.7, "Pants")
        shoe_m = M(shoes, 0.45, "Shoe")
        hand_m = skin_m
    puff = 1.22 if astro else 1.0

    root = _empty(name, None, location)
    sc = height / 1.75
    root.scale = (sc, sc, sc)
    root.rotation_euler = (0, 0, math.radians(heading))
    root["studio_mascot"] = name
    hips = _empty(name + ".hips", root)
    m.root, m.hips = root, hips

    # badan: profil bulat-putar lalu dipipihkan ke depan-belakang
    if fem:
        prof = [(0, 0.86), (0.15, 0.88), (0.175, 0.95), (0.13, 1.1), (0.155, 1.25), (0.165, 1.33), (0.17, 1.41), (0.14, 1.47), (0.05, 1.5), (0, 1.5)]
    else:
        prof = [(0, 0.86), (0.14, 0.88), (0.16, 0.96), (0.15, 1.08), (0.165, 1.2), (0.19, 1.33), (0.2, 1.41), (0.165, 1.47), (0.06, 1.5), (0, 1.5)]
    torso = lathe([(r * (1.12 if astro else 1.0), z) for r, z in prof], top, name + ".body", segments=40)
    torso.scale = (1, 0.62, 1)
    _part(torso, hips, name + ".body")
    _sph(hips, name + ".pelvis", (0, 0, 0.93), (0.17 * (1.12 if astro else 1), 0.11 * (1.15 if astro else 1), 0.1), pnt)
    if outfit == "lab":
        coat = lathe([(0.0, 0.6), (0.2, 0.6), (0.2, 0.9), (0.175, 1.08), (0.19, 1.3), (0.205, 1.42), (0.17, 1.47), (0, 1.5)],
                     top, name + ".coat", segments=40)
        coat.scale = (1, 0.66, 1)
        _part(coat, hips, name + ".coat")
    if outfit == "robe":
        gown = lathe([(0.0, 0.03), (0.27, 0.03), (0.25, 0.25), (0.2, 0.6), (0.17, 0.92), (0.15, 1.08), (0.165, 1.22), (0.17, 1.36), (0.13, 1.45), (0.0, 1.47)],
                     top, name + ".gown", segments=40)
        gown.scale = (1, 0.75, 1)
        _part(gown, hips, name + ".gown")
    if outfit in ("worker", "formal"):
        _part(prim("torus", (0, 0, 0.91), (0.152, 0.097, 0.07), mat=M("#2b2b2b", 0.5, "Belt")), hips, name + ".belt")
    m.anchors["belly"] = _empty(name + ".a_belly", hips, (0, -0.12, 1.1))
    m.anchors["back"] = _empty(name + ".a_back", hips, (0, 0.13, 1.25))
    m.anchors["feet"] = _empty(name + ".a_feet", root, (0, 0, 0))
    if astro:
        pack = M("#e4e4df", 0.7, "Pack")
        _rbox(hips, name + ".backpack", (0, 0.2, 1.2), (0.17, 0.08, 0.22), pack, r=0.04)
        _rbox(hips, name + ".chestbox", (0, -0.15, 1.27), (0.075, 0.03, 0.05), M("#9aa0a6", 0.5, "Box"), r=0.012)
        for k, c in enumerate(("#e0453a", "#3a8ee0", "#f2c14e")):
            _sph(hips, f"{name}.btn{k}", (-0.035 + 0.035 * k, -0.18, 1.27), 0.011, M(c, 0.4, f"Btn{k}"))

    # lengan: bahu -> siku -> tangan
    sh_w = 0.185 if fem else 0.215
    r_up, r_fa = (0.043, 0.036) if fem else (0.05, 0.042)
    long_sleeve = outfit != "casual"
    for side, sx in (("l", 1), ("r", -1)):
        sh = _empty(f"{name}.arm_{side}", hips, (sx * sh_w * (1.08 if astro else 1), 0, 1.41))
        _capsule(sh, f"{name}.upper_{side}", 0.045, -0.3, r_up * puff, top if long_sleeve else skin_m)
        # bahu (deltoid) membulat yang menyatukan lengan dengan badan
        _sph(hips, f"{name}.shoulder_{side}", (sx * (sh_w * (1.08 if astro else 1) - 0.035), 0, 1.425),
             (0.074 * puff, 0.06 * puff, 0.05 * puff), top)
        if not long_sleeve:
            _capsule(sh, f"{name}.sleeve_{side}", 0.05, -0.13, r_up * 1.18, top)
        el = _empty(f"{name}.elbow_{side}", sh, (0, 0, -0.29))
        el.rotation_euler = (math.radians(-8), 0, 0)
        _capsule(el, f"{name}.fore_{side}", 0.035, -0.25, r_fa * puff, top if long_sleeve else skin_m)
        _sph(el, f"{name}.hand_{side}", (0, -0.005, -0.285), (0.032 * puff, 0.026 * puff, 0.052 * puff), hand_m)
        m.anchors["hand_" + side] = _empty(f"{name}.a_hand_{side}", el, (0, -0.02, -0.31))
        m.joints["arm_" + side], m.joints["elbow_" + side] = sh, el
        # kaki: pinggul -> lutut -> sepatu
        hp = _empty(f"{name}.leg_{side}", hips, (sx * (0.095 if fem else 0.09), 0, 0.92))
        _capsule(hp, f"{name}.thigh_{side}", 0.04, -0.44, (0.07 if fem else 0.075) * puff, pnt)
        kn = _empty(f"{name}.knee_{side}", hp, (0, 0, -0.42))
        _capsule(kn, f"{name}.shin_{side}", 0.03, -0.45, 0.055 * puff, pnt)
        if astro:
            _rbox(kn, f"{name}.shoe_{side}", (0, -0.035, -0.44), (0.068, 0.13, 0.06), shoe_m, r=0.035)
        else:
            _rbox(kn, f"{name}.shoe_{side}", (0, -0.045, -0.455), (0.05, 0.12, 0.04), shoe_m, r=0.03)
        m.joints["leg_" + side], m.joints["knee_" + side] = hp, kn

    # leher & kepala (koordinat kepala relatif pivot leher di z=1.52)
    _capsule(hips, name + ".neckc", 1.6, 1.43, 0.05 if not fem else 0.045, skin_m)
    neck = _empty(name + ".neck", hips, (0, 0, 1.52))
    m.neck = neck
    H = (0.09, 0.103, 0.122) if fem else (0.093, 0.105, 0.122)
    hc = Vector((0, 0, 0.12))
    m.head = _sph(neck, name + ".head", tuple(hc), H, skin_m)

    def face_pt(x, z, out=0.0):
        """Titik di permukaan depan kepala pada (x, z) relatif pusat kepala."""
        q = max(0.0, 1 - (x / H[0]) ** 2 - (z / H[2]) ** 2)
        return hc + Vector((x, -H[1] * math.sqrt(q) - out, z))

    if astro:
        ring = M("#b9bcc0", 0.4, "Ring", metallic=0.6)
        _part(prim("torus", (0, 0, -0.02), (0.15, 0.15, 0.2), mat=ring), neck, name + ".ring")
        _sph(neck, name + ".helmet", (0, 0, 0.12), (0.165, 0.17, 0.175), M("#f4f4f0", 0.35, "Helmet"))
        _sph(neck, name + ".visor", (0, -0.07, 0.125), (0.13, 0.115, 0.12),
             M("#d8a23c", 0.12, "Visor", metallic=0.9))
    else:
        dark = M("#2a1e1a", 0.35, "Eye")
        white = M("#fbfbf8", 0.3, "EyeW")
        hair_m = M(hair, 0.65, "Hair")
        for sx in (1, -1):
            p = face_pt(sx * 0.034, 0.012, -0.002)
            piv = _empty(f"{name}.eye{sx}", neck, tuple(p))
            m.eye_pivots.append(piv)
            _sph(piv, f"{name}.eyeW{sx}", (0, 0, 0), (0.017, 0.008, 0.011), white)
            _sph(piv, f"{name}.iris{sx}", (0, -0.005, 0), (0.0095, 0.006, 0.0095), dark)
            _rbox(neck, f"{name}.brow{sx}", tuple(face_pt(sx * 0.035, 0.038, -0.002)), (0.018, 0.004, 0.0045), hair_m, r=0.003)
            _sph(neck, f"{name}.ear{sx}", tuple(hc + Vector((sx * H[0] * 0.97, 0.005, 0.0))), (0.014, 0.022, 0.03), skin_m)
        _sph(neck, name + ".nose", tuple(face_pt(0, -0.012, 0.004)), (0.013, 0.016, 0.02), skin_m)
        lips = M("#b0605a" if fem else "#9c5a50", 0.5, "Lips")
        pts = [tuple(face_pt(x, -0.048 - 0.006 * (1 - abs(x) / 0.022), 0.001)) for x in (-0.022, -0.011, 0, 0.011, 0.022)]
        _part(tube(pts, 0.0035, lips), neck, name + ".mouth")
        if hair_style != "bald":
            _cap_hair(neck, name + ".hair", (0, 0.006, 0.128), (H[0] * 1.07, H[1] * 1.07, H[2] * 1.05), hair_m,
                      0.42, -0.25)
            if hair_style == "long":
                _sph(neck, name + ".hairback", (0, 0.06, 0.03), (0.1, 0.06, 0.15), hair_m)
            elif hair_style == "bun":
                _sph(neck, name + ".bun", (0, 0.085, 0.2), 0.045, hair_m)
        if outfit == "worker":
            hat = M("#f6c344", 0.35, "Hat")
            _sph(neck, name + ".hardhat", (0, 0, 0.2), (0.108, 0.118, 0.085), hat)
            _part(prim("cylinder", (0, -0.02, 0.195), (0.13, 0.145, 0.007), mat=hat), neck, name + ".brim")
            _rbox(neck, name + ".ridge", (0, 0, 0.278), (0.012, 0.1, 0.012), hat, r=0.008)
    top_z = 0.12 + (0.175 if astro else H[2])
    m.anchors["head"] = _empty(name + ".a_head", neck, tuple(hc))
    m.anchors["head_top"] = _empty(name + ".a_top", neck, (0, 0, top_z))
    m.anchors["face"] = _empty(name + ".a_face", neck, (0, -(0.19 if astro else H[1] + 0.03), 0.12))
    return m


HOSTS = {"robo": (_robot, "Robo"), "oyen": (_cat, "Oyen")}  # id -> (pembuat model, nama objek)

HOST_ID = "robo"  # diisi runner dari job.json ("maskot"); "none" = video tanpa maskot pemandu


def host(location=(0, 0, 0), height=1.2, heading=0):
    """Maskot pemandu pilihan pengguna (HOST_ID: robo, oyen, ...) dengan desain tetap. Tidak ada parameter warna/bentuk:
    selalu on-model. Satu per scene. Kembalikan Mascot yang sama seperti S.mascot (idle, walk, wave, point, cheer, ...)."""
    if HOST_ID == "none":
        raise RuntimeError("Video ini tanpa maskot pemandu: hapus semua pemanggilan S.host().")
    if any(o.get("studio_host") for o in bpy.data.objects):
        raise RuntimeError("S.host() hanya boleh dipanggil sekali per scene.")
    build, name = HOSTS.get(HOST_ID, HOSTS["robo"])
    m = build(name, location, height, heading)
    m.root["studio_host"] = 1
    return m


def check_host(scene_index):
    """Pemandu wajib muncul di setiap scene (kecuali video tanpa maskot). Kembalikan pesan masalah atau None."""
    if HOST_ID == "none":
        return None
    if not any(o.get("studio_host") for o in bpy.data.objects):
        return f"scene {scene_index + 1} tidak memuat maskot pemandu: panggil m = S.host(...) dan animasikan di scene ini."
    return None


def _descendants(obj):
    out = []
    for c in obj.children:
        out.append(c)
        out += _descendants(c)
    return out


def check_mascots(frames=(0,)):
    """Cek semua maskot di scene: setiap bagian (termasuk benda yang di-attach) harus menyentuh/menancap ke bagian lain
    yang terhubung ke badan. Kembalikan daftar pesan masalah (kosong = aman)."""
    from mathutils.bvhtree import BVHTree
    problems = []
    roots = [o for o in bpy.data.objects if o.get("studio_mascot") or o.get("studio_assembly")]
    if not roots:
        return problems
    sc = bpy.context.scene
    for f in frames:
        sc.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        for root in roots:
            parts = [o for o in _descendants(root) if o.type in ("MESH", "CURVE", "FONT", "META") and not o.hide_render]
            trees = {}
            for o in parts:
                ev = o.evaluated_get(dg)
                try:
                    me = ev.to_mesh()
                except RuntimeError:
                    continue
                mw = o.matrix_world
                verts = [mw @ v.co for v in me.vertices]
                polys = [tuple(p.vertices) for p in me.polygons]
                if verts and polys:
                    trees[o.name] = (BVHTree.FromPolygons(verts, polys), verts)
                ev.to_mesh_clear()
            names = list(trees)
            parent = {n: n for n in names}

            def find(n):
                while parent[n] != n:
                    parent[n] = parent[parent[n]]
                    n = parent[n]
                return n

            def inside(p, tree):
                loc, nor, _, _ = tree.find_nearest(p)
                return loc is not None and (p - loc).dot(nor) < 0

            for i, a in enumerate(names):
                ta, va = trees[a]
                for b in names[i + 1:]:
                    if find(a) == find(b):
                        continue
                    tb, vb = trees[b]
                    if ta.overlap(tb) or inside(va[0], tb) or inside(vb[0], ta):
                        parent[find(a)] = find(b)
            if root.get("studio_assembly"):
                if len(names) < 2:
                    continue

                def vol(n):
                    v = trees[n][1]
                    return ((max(p.x for p in v) - min(p.x for p in v)) * (max(p.y for p in v) - min(p.y for p in v))
                            * (max(p.z for p in v) - min(p.z for p in v)))
                body = max(names, key=vol)
                kind = "benda"
            else:
                body = root.name + ".body"
                kind = "maskot"
            if body not in parent:
                continue
            loose = sorted(n for n in names if find(n) != find(body))
            if loose:
                problems.append(f"{kind} '{root.name}' frame {f}: bagian melayang/tidak menempel ke '{body}': {', '.join(loose)}")
    sc.frame_set(0)
    return problems
