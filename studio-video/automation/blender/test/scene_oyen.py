"""Tes maskot Oyen (S.host dengan maskot oyen): CAM=front|side|wave."""
import os


def scene_1(S, ctx):
    S.HOST_ID = "oyen"
    S.sky()
    S.sun(energy=3.5, rotation=(55, 0, 25), color=(1, 0.95, 0.88))
    S.area_light((-2.5, -3.5, 3), 400, 4, (1, 0.93, 0.85), (0, 0, 0.6))
    S.ground(size=40, mat=S.material(S.hex_color("#cfe8b8"), 0.8))
    cam = os.environ.get("CAM", "front")
    c = S.host((0, 0, 0), 1.0, heading=0 if cam != "side" else -35)
    if cam == "wave":
        c.pose(0, arm_r=c.raise_("r", 130))
    S.camera([(0, (0, -2.0, 0.85), (0, 0, 0.62))], lens=40)


SCENES = [scene_1]
