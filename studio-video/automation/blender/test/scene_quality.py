"""Tes kualitas: pohon kartun S.tree, judul di dalam kabut, kabut dibatasi, model berat ditolak, Robo + teman."""


def scene_1(S, ctx):
    S.world_hdri("clear sky", strength=1.2, rotation=30)
    S.sun(energy=4, rotation=(50, 0, 30), color=(1, 0.95, 0.85))
    S.area_light((-2.5, -3.5, 3), 450, 4, (1, 0.9, 0.8), (0, 0, 0.7))
    if __import__("os").environ.get("NOFOG") != "1": S.fog(density=0.04, color=S.hex_color("#cfe6f2"))  # sengaja tebal: harus dibatasi kit
    S.ground(size=60, mat=S.material(S.hex_color("#7ccf5a"), 0.8))
    for k, (kind, x, y, h) in enumerate([("round", -2.6, 3.5, 3.2), ("pine", 2.6, 4.0, 3.6), ("palm", 4.2, 6.5, 3.8),
                                        ("autumn", -4.5, 7.0, 3.0), ("blossom", 0.5, 7.5, 3.0)]):
        S.tree((x, y, 0), h, kind=kind, seed=k + 1, name=f"Tree{k}")
    try:
        S.model("tree", location=(6, 8, 0), height=4)
        print("HEAVY_NOT_REJECTED")
    except Exception as e:
        print("HEAVY_REJECTED", e)
    robo = S.host((-0.45, 0, 0), 1.2)
    pal = S.mascot("Kucing", (0.55, 0.1, 0), 0.9, color="#f39c4a", belly="#fff3e0", ears="pointy", tail="long", body="round")
    robo.wave(0, 60)
    pal.idle(0, 60)
    cam = S.camera([(0, (0.1, -3.6, 1.2), (0.05, 0, 0.75)), (ctx["duration"] - 1, (0.3, -3.3, 1.1), (0.05, 0, 0.75))], lens=30)
    S.title(cam, "MENGUAP", 0)


SCENES = [scene_1]
