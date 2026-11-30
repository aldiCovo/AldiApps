def scene_1(S, ctx):
    d = ctx["duration"]
    S.world_hdri("night sky stars", strength=0.6)
    S.sun(energy=1.5, rotation=(60, 0, 140), color=(0.7, 0.8, 1.0))
    S.ground(size=80, mat=S.texture_material("forest ground", scale=20), hills=1.2)
    tree = S.model("tree", location=(4, 6, 0), height=6)
    S.scatter(S.model("rock", height=0.8), 12, area=(-15, 15, 2, 25), seed=3, avoid=[(0, 0, 3)])
    body = S.prim("sphere", (0, 0, 1), (1.2, 0.8, 0.8), mat=S.material(S.hex_color("#8a97a8"), 0.6), name="Badak")
    head = S.prim("sphere", (0, -1.0, 1.2), (0.5, 0.6, 0.45), mat=S.material(S.hex_color("#8a97a8"), 0.6))
    horn = S.prim("cone", (0, -1.55, 1.55), (0.12, 0.12, 0.3), rotation=(-30, 0, 0), mat=S.material(S.hex_color("#e8dcc0"), 0.4))
    rhino = S.group("Sonda", [body, head, horn])
    S.pop_in(rhino, 3, 10)
    S.bob(rhino, 15, d, amp=0.05, period=24)
    title = S.text3d("1 TEMPAT?!", (0, 2, 3.5), size=1.2, mat=S.material(S.hex_color("#ffd23f"), 0.3, emission=S.hex_color("#ffd23f"), emission_strength=2))
    S.pop_in(title, S.at(ctx["words"], "satu", 70), 8)
    S.camera([(0, (0, -9, 2.5), (0, 0, 1.2)), (d - 1, (3, -6, 2), (0, 0, 1.4))], lens=35)
SCENES = [scene_1]
