"""Tes patung: S.human(mono, robe) + benda di tangan + S.assemble (BROKEN=1 -> harus ditolak cek)."""
import math
import os


def scene_1(S, ctx):
    S.sky()
    S.sun(energy=3.5, rotation=(50, 0, 30), color=(1, 0.95, 0.88))
    S.ground(size=40, mat=S.material(S.hex_color("#cfe8b8"), 0.8))
    stone = S.material(S.hex_color("#8a8f96"), 0.8)
    base = S.prim("cube", (0, 0, 0.6), (0.7, 0.7, 0.6), mat=stone, name="Base", bevel=0.03)
    green = "#6fa595"
    m = S.human("Liberty", (0, 0, 1.2), 2.6, 0, "robe", "female", hair_style="bun", mono=green)
    m.pose(0, arm_r=(0, 165, 0), arm_l=(-35, 0, 0))
    S.bpy.context.scene.frame_set(0)
    S.bpy.context.view_layer.update()
    cu = S.material(S.hex_color(green), 0.72)
    # mahkota: cincin + 7 sinar dari kepala
    top = m.anchor("head")
    crown = S.prim("torus", (top.x, top.y, top.z + 0.08), (0.14, 0.14, 0.1), mat=cu, name="Crown")
    m.attach(crown, "head")
    for k in range(7):
        a = math.radians(-60 + 20 * k)
        p = (top.x + 0.24 * math.sin(a), top.y - 0.05, top.z + 0.1 + 0.24 * math.cos(a))
        ray = S.prim("cone", p, (0.03, 0.03, 0.16), (0, math.degrees(a), 0), mat=cu, name=f"Ray{k}")
        m.attach(ray, "head")
    h = m.anchor("hand_r")
    torch = S.prim("cylinder", (h.x, h.y, h.z + 0.1), (0.04, 0.04, 0.2), mat=cu, name="Torch")
    m.attach(torch, "hand_r")
    fl = S.prim("sphere", (h.x, h.y, h.z + 0.33), (0.07, 0.07, 0.1), mat=S.material(S.hex_color("#ffd34d"), 0.3, emission=S.hex_color("#ffd34d"), emission_strength=4), name="Flame")
    m.attach(fl, "hand_r")
    hl = m.anchor("hand_l")
    tab = S.prim("cube", (hl.x, hl.y - 0.04, hl.z + 0.05), (0.03, 0.12, 0.18), mat=cu, name="Tablet", bevel=0.01)
    m.attach(tab, "hand_l")
    # benda rakitan: rumah kecil
    wall = S.prim("cube", (2.5, 0, 0.5), (0.6, 0.6, 0.5), mat=S.material(S.hex_color("#e9c46a"), 0.7), name="Wall")
    roof = S.prim("cone", (2.5, 0, 1.0 + (0.6 if os.environ.get("BROKEN") else 0.25)), (0.9, 0.9, 0.5), mat=S.material(S.hex_color("#c0392b"), 0.6), name="Roof")
    S.assemble("House", [wall, roof])
    S.camera([(0, (1.2, -7, 2.6), (0.6, 0, 2.2))], lens=35)


SCENES = [scene_1]
