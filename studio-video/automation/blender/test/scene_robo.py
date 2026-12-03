"""Tes desain Robo (S.host): close-up depan, 3/4, dan pose melambai. CAM=front|side|wave."""
import os


def scene_1(S, ctx):
    S.world_color(S.hex_color("#dfe7f2"), 0.8)
    S.sun(energy=3, rotation=(55, 0, 25), color=(1, 0.95, 0.88))
    S.area_light((-2.5, -3.5, 3), 400, 4, (1, 0.93, 0.85), (0, 0, 0.7))
    S.area_light((3, -2, 2), 200, 4, (0.7, 0.8, 1), (0, 0, 0.7))
    S.ground(size=40, mat=S.material(S.hex_color("#c8d3e0"), 0.7))
    cam = os.environ.get("CAM", "front")
    r = S.host((0, 0, 0), 1.2, heading=0 if cam != "side" else -30)
    if cam == "wave":
        r.pose(0, arm_r=r.raise_("r", 130))
    S.camera([(0, (0, -3.2, 0.85), (0, 0, 0.62))], lens=40)


SCENES = [scene_1]
