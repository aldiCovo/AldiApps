import math


def bee(S, loc=(0, 0, 1.2)):
    x, y, z = loc
    yellow = S.material(S.hex_color("#ffc53d"), 0.45)
    dark = S.material(S.hex_color("#2b1d14"), 0.5)
    body = S.blob([((0, 0.15, 0), (0.42, 0.55, 0.42)), ((0, -0.45, 0.12), 0.36)], mat=yellow, name="BeeBody", location=loc)
    stripes = [S.prim("torus", (x, y + 0.05 + k * 0.28, z), (0.43, 0.43, 0.18), rotation=(90, 0, 0), mat=dark) for k in range(2)]
    eyes = S.eyes((x, y - 0.72, z + 0.18), spacing=0.26, size=0.085)
    ant = [S.tube([(x + s * 0.1, y - 0.55, z + 0.4), (x + s * 0.2, y - 0.7, z + 0.75), (x + s * 0.32, y - 0.8, z + 0.85)], 0.018, dark) for s in (-1, 1)]
    tips = [S.prim("sphere", (x + s * 0.32, y - 0.8, z + 0.85), (0.05,) * 3, mat=dark) for s in (-1, 1)]
    wing_mat = S.material((0.85, 0.95, 1.0), 0.1, alpha=0.5)
    leaf = [(0, 0), (0.25, 0.1), (0.4, 0.35), (0.3, 0.6), (0.1, 0.55), (-0.05, 0.3)]
    wings = [S.shape([(s * px, py) for px, py in leaf], 0.02, 0.01, wing_mat, location=(x + s * 0.15, y + 0.05, z + 0.35), rotation=(15, 0, 0)) for s in (-1, 1)]
    stinger = S.prim("cone", (x, y + 0.75, z), (0.06, 0.06, 0.15), rotation=(-90, 0, 0), mat=dark)
    return S.group("Bee", [body, *stripes, *eyes, *ant, *tips, *wings, stinger])


def scene_1(S, ctx):
    d = ctx["duration"]
    S.world_color(S.hex_color("#f6c88a"), 0.8)
    S.sun(energy=3, rotation=(55, 0, 25), color=(1, 0.92, 0.8))
    S.area_light((-3, -4, 4), 400, 4, (1, 0.85, 0.7), (0, 0, 1))
    S.ground(size=40, mat=S.material(S.hex_color("#8a5a2b"), 0.7))
    comb_mat = S.material(S.hex_color("#f2a93b"), 0.35)
    for i in range(-3, 4):
        for j in range(0, 4):
            S.shape(S.polygon(6, 0.5), 0.3, 0.04, comb_mat, location=(i * 0.9 + (j % 2) * 0.45, 4 + j * 0.15, 0.5 + j * 0.78), rotation=(90, 0, 0))
    glass = S.material((1, 0.75, 0.3), 0.1, alpha=0.85)
    S.lathe([(0, 0), (0.5, 0), (0.56, 0.08), (0.56, 0.9), (0.42, 1.0), (0.42, 1.12), (0, 1.12)], glass, location=(1.3, 0, 0))
    S.lathe([(0, 0), (0.46, 0), (0.48, 0.05), (0.48, 0.15), (0, 0.18)], S.material(S.hex_color("#c0392b"), 0.4), location=(1.3, 0, 1.12))
    b = bee(S, (-0.6, 0, 1.4))
    S.bob(b, 0, d, amp=0.08, period=20)
    cam = S.camera([(0, (0, -6, 1.8), (0, 0, 1.2)), (d - 1, (0.8, -5, 1.6), (0, 0, 1.2))], lens=32)
    S.title(cam, "MADU ASLI", frame=0, color="#ffffff")


SCENES = [scene_1]
