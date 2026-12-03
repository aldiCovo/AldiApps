"""Tes gaya diorama: gunung terbelah berlapis, laut, pohon low-poly, matahari, uap heksagon naik, Robo kecil."""


def world(S):
    S.sky()
    S.sun(energy=3.5, rotation=(50, 0, 35), color=(1, 0.96, 0.9))
    S.area_light((-4, -8, 6), 800, 8, (1, 0.97, 0.92), (1, 0, 1))
    prof = [(-0.6, -0.45), (-0.2, 0.2), (1.2, 0.9), (2.4, 1.3), (3.6, 3.4), (4.6, 2.0), (6.0, 1.1), (8.0, 0.9)]
    c = S.cutaway(prof, depth=5, layers=[(("#c9a066", "#a27a45"), 0.9), (("#7f8fa0", "#5d6c7d"), 0.8), (("#615a55", "#4a4440"), None)],
                  base=-2.5, grass="#6dbb4a")
    S.water_block(-9, -0.55, -0.15, -2.5, 5, "#2f7fc4")
    pine = S.tree((0, 0, -50), 0.9, kind="pine", low=True, name="Pine")
    r = S.rand(3)
    for i in range(28):
        x = r.uniform(0.3, 7.5)
        y = r.uniform(-2.2, 2.4)
        S.duplicate(pine, (x, y, c.height(x)), scale=r.uniform(0.6, 1.2))
    sun = S.prim("sphere", (0.6, 4, 5.4), (0.55, 0.55, 0.55), mat=S.material(S.hex_color("#ffd84a"), 0.5, emission=S.hex_color("#ffd84a"), emission_strength=2.0))
    return c


def scene_1(S, ctx):
    d = ctx["duration"]
    c = world(S)
    S.flow([(-3.0, -1.0, 0.0), (-1.5, 0, 2.2), (0.5, 1.5, 4.2), (1.3, 3, 5.6)], 0, d, count=40, travel=90, kind="hex", size=0.09, spread=0.6)
    robo = S.host((-0.1, -1.6, c.height(-0.1)), 0.7, heading=20)
    robo.point(10, d - 10, side="l")
    S.camera([(0, (2.2, -12, 3.2), (1.8, 0, 1.6)), (d - 1, (1.4, -11, 3.0), (1.6, 0, 1.6))], lens=32)


SCENES = [scene_1]
