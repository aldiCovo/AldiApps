"""Tes maskot pemandu Robo (S.host) di samping karakter topik (badak), dengan semua aksi. CAM=close untuk close-up Robo."""
import os


def scene_1(S, ctx):
    d = ctx["duration"]
    S.world_color(S.hex_color("#f6d9b0"), 0.9)
    S.sun(energy=3, rotation=(55, 0, 25), color=(1, 0.93, 0.82))
    S.area_light((-3, -5, 4), 500, 5, (1, 0.9, 0.8), (0, 0, 0.8))
    S.ground(size=40, mat=S.material(S.hex_color("#9cbf7a"), 0.8))
    robo = S.host((-0.55, 0, 0), 1.2)
    rhino = S.mascot("Badak", (0.75, 0.2, 0), 1.1, color="#8d8f94", belly="#c9cbd0", ears="round", body="chubby",
                     snout="muzzle", snout_color="#a7a9ae")
    robo.idle(0, 10)
    robo.wave(10, 50)
    robo.walk(52, 80, to=(-0.2, -0.2))
    robo.turn(82, 0)
    robo.point(95, 130, side="l")
    robo.look(135, yaw=-20, tilt=10)
    robo.cheer(150)
    robo.hop(178)
    robo.blink(190)
    rhino.look(10, yaw=-25)
    rhino.hop(70)
    if os.environ.get("CAM") == "close":
        S.camera([(0, (-0.55, -2.6, 1.1), (-0.55, 0, 0.85))], lens=40)
    else:
        S.camera([(0, (0.1, -5.2, 1.3), (0.1, 0, 0.7)), (d - 1, (0.2, -4.8, 1.2), (0.1, 0, 0.7))], lens=32)


SCENES = [scene_1]
