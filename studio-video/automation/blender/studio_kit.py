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


def find_asset(kind, query):
    """Id aset Poly Haven paling cocok untuk kata kunci (bahasa Inggris). kind: hdris | textures | models."""
    idx = _index(kind)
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


def fog(density=0.02, color=(0.6, 0.7, 0.9), size=200.0):
    """Kabut volumetrik dalam kubus besar (pakai density kecil: 0.005-0.05)."""
    bpy.ops.mesh.primitive_cube_add(size=size, location=(0, 0, size / 2 - 1))
    cube = bpy.context.active_object
    cube.name = "Fog"
    mat = bpy.data.materials.new("Fog")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    vol = nt.nodes.new("ShaderNodeVolumePrincipled")
    vol.inputs["Density"].default_value = density
    vol.inputs["Color"].default_value = (*color, 1)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(vol.outputs["Volume"], out.inputs["Volume"])
    cube.data.materials.append(mat)
    cube.visible_shadow = False
    return cube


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
        mw = c.matrix_world.copy()
        c.parent = root
        c.matrix_parent_inverse = root.matrix_world.inverted()
        c.matrix_world = mw
    return root


def model(query, location=(0, 0, 0), rotation=(0, 0, 0), height=None, res="1k", name=None):
    """Impor model Poly Haven (mis. 'dead tree', 'rock', 'fern', 'boulder', 'wooden crate'). Kembali sebagai empty induk.
    height = tinggi akhir dalam meter (skala otomatis)."""
    aid = find_asset("models", query)
    g = _files(aid)["gltf"][res]["gltf"]
    base = os.path.join(CACHE, "models", aid, res)
    main = _get(g["url"], os.path.join(base, os.path.basename(g["url"])))
    for rel, info in g.get("include", {}).items():
        _get(info["url"], os.path.join(base, rel))
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=main)
    new = [o for o in bpy.data.objects if o not in before]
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
    final = tuple(to_scale) if to_scale else tuple(obj.scale)
    key(obj, frame, scale=(0, 0, 0))
    key(obj, frame + int(duration * 0.7), scale=tuple(v * 1.12 for v in final))
    key(obj, frame + duration, scale=final)


def bob(obj, start, end, amp=0.1, period=30, axis=2):
    """Naik-turun halus (bernapas/melayang) antara frame start..end."""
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
    parts = [((x,y,z) relatif, radius), ...] atau ((x,y,z), (sx,sy,sz)) untuk elipsoid. Bagian yang berdekatan menyatu mulus."""
    mb = bpy.data.metaballs.new(name)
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
            el.radius = max(size) * 1.6
            m = max(size)
            el.size_x, el.size_y, el.size_z = (s / m * el.radius * 0.62 for s in size)
        el.co = loc
        el.stiffness = 2.0
    obj = bpy.data.objects.new(name, mb)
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


def title(cam, text, frame=0, color="#ffd23f", y=0.28, width=0.82, distance=6.0, emission=1.5, extrude=0.06, duration=8):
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
