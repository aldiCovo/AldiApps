"""Tes maskot: 5 variasi berdiri berjajar, dengan aksi (melambai, melompat, berjalan, menunjuk, menoleh)."""


def scene_1(S, ctx):
    d = ctx["duration"]
    S.world_color(S.hex_color("#f6d9b0"), 0.9)
    S.sun(energy=3, rotation=(55, 0, 25), color=(1, 0.93, 0.82))
    S.area_light((-3, -5, 4), 500, 5, (1, 0.9, 0.8), (0, 0, 0.8))
    S.ground(size=40, mat=S.material(S.hex_color("#c9a67a"), 0.8))
    bear = S.mascot("Bear", (-1.6, 0, 0), 1.2, color="#7a4a2a", belly="#f1e2c6", limbs="#e9b98a", ears="pointy", hat="safari")
    cat = S.mascot("Cat", (-0.4, 0.3, 0), 1.0, color="#f39c4a", belly="#fff3e0", ears="pointy", tail="long", body="round")
    bunny = S.mascot("Bunny", (0.8, 0.3, 0), 1.0, color="#f4f1ee", belly="#ffd9e0", ears="long", eyes="dot", tail="round")
    kid = S.mascot("Kid", (1.9, 0, 0), 1.2, color="#3d7bd9", belly=None, limbs="#f0c49b", head_color="#f0c49b", ears="none", snout="none",
                   body="tall", hat="cap", hat_color="#e74c3c")
    bird = S.mascot("Bird", (0.2, -0.9, 0), 0.7, color="#4fc3f7", belly="#fff59d", ears="none", snout="beak", body="chubby", hat="party")
    bear.wave(5, 60)
    cat.hop(10)
    cat.hop(40)
    bunny.look(5, yaw=30)
    bunny.blink(30)
    kid.point(5, 60, side="l")
    bird.walk(5, 60, (0.9, -1.3))
    bird.turn(62, 0)
    leaf = S.shape([(0, 0), (0.08, 0.05), (0.1, 0.15), (0.03, 0.2), (-0.03, 0.12)], 0.02, 0.005, S.material(S.hex_color("#4caf50"), 0.5),
                   location=tuple(kid.anchor("hand_r")))
    kid.attach(leaf, "hand_r")
    S.camera([(0, (0.1, -7.5, 1.4), (0.1, 0, 0.7)), (d - 1, (0.3, -6.8, 1.3), (0.1, 0, 0.7))], lens=40)


SCENES = [scene_1]


def scene_close(S, ctx):
    """Close-up beruang safari & anak untuk cek detail sambungan."""
    scene_1(S, ctx)
    import bpy
    cam = bpy.context.scene.camera
    cam.animation_data_clear()
    bpy.data.objects["CamTarget"].animation_data_clear()
    import os
    x = float(os.environ.get("CAMX", "0.2"))
    cam.location = (x, -3.2, 1.0)
    bpy.data.objects["CamTarget"].location = (x, 0, 0.7)
