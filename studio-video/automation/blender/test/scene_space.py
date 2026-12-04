"""Tes alat sinematik v3: space, planet, crater_ground, flame, puff, bevel, lathe roket."""


def scene_1(S, ctx):
    S.space()
    S.sun(energy=4.5, rotation=(35, 0, -60), color=(1, 0.96, 0.9))
    S.area_light((5, 3, 3), 300, 6, S.hex_color("#7cc8ff"), (0, 0, 1))
    S.crater_ground(size=40, seed=3)
    S.planet((-6, 30, 9), 4.0, "earth", spin=20, start=0)
    steel = S.material(S.hex_color("#e9ecef"), 0.35)
    dark = S.material(S.hex_color("#202326"), 0.5)
    body = S.lathe([(0, 0), (0.42, 0), (0.42, 2.2), (0.36, 2.6), (0.36, 3.3), (0.22, 3.8), (0.08, 4.2), (0, 4.3)], steel, "Rocket", (0, 0, 1.2))
    bands = [S.prim("cylinder", (0, 0, z), (0.43, 0.43, 0.06), mat=dark) for z in (1.9, 3.0, 4.1)]
    fins = [S.prim("cube", (0.45 * x, 0.45 * y, 1.45), (0.03 + 0.2 * abs(x), 0.03 + 0.2 * abs(y), 0.3), mat=dark, bevel=0.01)
            for x, y in ((1, 0), (-1, 0), (0, 1), (0, -1))]
    S.bevel(bands)
    S.flame((0, 0, 1.2), 1.6, 0.36, start=0)
    S.puff((0, 0, 0), -20, count=16, radius=2.2, duration=50)
    S.camera([(0, (2.5, -9, 2.5), (0, 0, 2.6)), (ctx["duration"] - 1, (3.5, -8, 3.2), (0, 2, 3.4))], lens=30)


SCENES = [scene_1]
