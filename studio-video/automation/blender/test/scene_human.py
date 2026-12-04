"""Tes S.human: deretan pakaian (CAM=front|side|walk)."""
import os


def scene_1(S, ctx):
    S.sky()
    S.sun(energy=3.5, rotation=(55, 0, 25), color=(1, 0.95, 0.88))
    S.area_light((-2.5, -4, 3), 500, 5, (1, 0.93, 0.85), (0, 0, 1))
    S.ground(size=40, mat=S.material(S.hex_color("#cfe8b8"), 0.8))
    cam = os.environ.get("CAM", "front")
    head = -35 if cam == "side" else 0
    people = [
        S.human("Ana", (-2.4, 0, 0), 1.65, head, "casual", "female", shirt="#e0567a", pants="#33415c", hair="#3b2418"),
        S.human("Budi", (-1.2, 0, 0), 1.78, head, "formal"),
        S.human("Citra", (0, 0, 0), 1.68, head, "lab", "female", hair_style="bun", skin="#c98e66"),
        S.human("Dodi", (1.2, 0, 0), 1.75, head, "worker", skin="#a8714f"),
        S.human("Neil", (2.4, 0, 0), 1.8, head, "astronaut"),
    ]
    d = ctx["duration"]
    if cam == "walk":
        for i, p in enumerate(people):
            p.walk(0, d - 5, (p.root.location.x, -1.5))
    else:
        people[1].wave(0, d - 1)
        people[4].point(0, d - 1)
    S.camera([(0, (0, -6.2, 1.25), (0, 0, 0.95))], lens=32)


SCENES = [scene_1]
