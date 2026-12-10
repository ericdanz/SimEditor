"""Render fast headless preview screenshots (user POV + 3/4 overview) for SimEditor.

Uses Cycles CPU with low sample count so it works reliably on headless Linux
servers (no X11/EGL/GPU display required) as well as macOS. Never saves the
opened .blend file.

Usage:
  blender --background --factory-startup --python blender/render_views.py -- \
    <scene.blend> <out_dir> <prefix> \
    --hit x,y,z [--normal x,y,z] [--cam-pos x,y,z] [--cam-fwd x,y,z] \
    [--target-name "..."] [--sim-id "..."] [--mark-hit] [--samples 10]
"""

from __future__ import annotations

import json
import math
import os
import sys
import bpy
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import sim_helpers


def _parse_vec3(raw: str | None) -> Vector | None:
    if not raw:
        return None
    parts = [float(p.strip()) for p in raw.split(",")]
    if len(parts) != 3:
        return None
    return Vector((parts[0], parts[1], parts[2]))


def parse_args():
    argv = sys.argv
    user_args = argv[argv.index("--") + 1 :] if "--" in argv else []

    positional = []
    opts = {}
    flags = set()
    i = 0
    while i < len(user_args):
        arg = user_args[i]
        if arg.startswith("--"):
            if arg in ("--mark-hit",):
                flags.add(arg)
                i += 1
            elif i + 1 < len(user_args):
                opts[arg] = user_args[i + 1]
                i += 2
            else:
                i += 1
        else:
            positional.append(arg)
            i += 1

    if len(positional) < 3:
        print(
            "Usage: render_views.py -- <blend> <out_dir> <prefix> [--hit x,y,z ...]",
            file=sys.stderr,
        )
        sys.exit(1)

    return {
        "blend_path": os.path.abspath(positional[0]),
        "out_dir": os.path.abspath(positional[1]),
        "prefix": positional[2],
        "hit": _parse_vec3(opts.get("--hit")),
        "normal": _parse_vec3(opts.get("--normal")),
        "cam_pos": _parse_vec3(opts.get("--cam-pos")),
        "cam_fwd": _parse_vec3(opts.get("--cam-fwd")),
        "target_name": opts.get("--target-name"),
        "sim_id": opts.get("--sim-id"),
        "mark_hit": "--mark-hit" in flags,
        "samples": int(opts.get("--samples", "10")),
        "width": int(opts.get("--width", "640")),
        "height": int(opts.get("--height", "480")),
    }


def configure_fast_cycles(scene, width: int, height: int, samples: int):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = max(4, samples)
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.08
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 2
    scene.cycles.diffuse_bounces = 1
    scene.cycles.glossy_bounces = 1
    scene.cycles.transmission_bounces = 1
    scene.cycles.transparent_max_bounces = 2
    scene.cycles.volume_bounces = 0

    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 88
    scene.render.use_persistent_data = True

    # Ensure the preview isn't pitch black if the .blend has no lights/world
    world = scene.world
    if world is None:
        world = bpy.data.worlds.new("SimEditorPreviewWorld")
        scene.world = world
    if world.node_tree is None:
        world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg is not None:
        strength = float(bg.inputs["Strength"].default_value)
        col = bg.inputs["Color"].default_value
        brightness = (col[0] + col[1] + col[2]) / 3.0 * strength
        if brightness < 0.25 and not bg.inputs["Color"].is_linked:
            bg.inputs["Color"].default_value = (0.35, 0.37, 0.40, 1.0)
            bg.inputs["Strength"].default_value = 0.85

    has_lights = any(o.type == "LIGHT" and not o.hide_render for o in bpy.data.objects)
    if not has_lights:
        sun_data = bpy.data.lights.new("SimEditorPreviewSun", type="SUN")
        sun_data.energy = 2.2
        sun_obj = bpy.data.objects.new("SimEditorPreviewSun", sun_data)
        sun_obj.rotation_euler = (math.radians(52), math.radians(18), math.radians(35))
        scene.collection.objects.link(sun_obj)


def look_at(cam_obj, pos: Vector, target: Vector):
    cam_obj.location = pos
    direction = target - pos
    if direction.length < 1e-4:
        direction = Vector((0.0, 1.0, 0.0))
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def add_hit_marker(scene, hit: Vector, radius: float):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=10, radius=radius, location=hit)
    marker = bpy.context.object
    marker.name = "__SimEditor_HitMarker__"
    mat = sim_helpers.create_material(
        "__SimEditor_HitMarkerMat__",
        base_color=(0.05, 0.9, 1.0, 1.0),
        roughness=0.2,
        emission_color=(0.05, 0.9, 1.0, 1.0),
        emission_strength=4.0,
    )
    marker.data.materials.append(mat)
    return marker


def main():
    args = parse_args()
    if not os.path.exists(args["blend_path"]):
        print(f"[SimEditor] Blend not found: {args['blend_path']}", file=sys.stderr)
        sys.exit(1)

    os.makedirs(args["out_dir"], exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=args["blend_path"])
    scene = bpy.context.scene
    configure_fast_cycles(scene, args["width"], args["height"], args["samples"])

    target_obj = sim_helpers.find_obj(args["target_name"], args["sim_id"])
    hit = args["hit"]
    normal = args["normal"]

    if target_obj is not None:
        _, _, obj_center, obj_size = sim_helpers.world_bbox(target_obj)
        obj_radius = max(0.35, obj_size.length * 0.5)
    else:
        obj_center = hit.copy() if hit is not None else Vector((0.0, 0.0, 1.0))
        obj_radius = 1.2

    focus = hit.copy() if hit is not None else obj_center.copy()

    # Create temporary preview camera
    cam_data = bpy.data.cameras.new("__SimEditor_PreviewCam__")
    cam_data.lens = 28.0
    cam_data.clip_start = 0.05
    cam_data.clip_end = 200.0
    cam_obj = bpy.data.objects.new("__SimEditor_PreviewCam__", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    # Subtle fill light near camera so dark interiors remain readable
    fill_data = bpy.data.lights.new("__SimEditor_CamFill__", type="POINT")
    fill_data.energy = 25.0
    fill_data.shadow_soft_size = 0.6
    fill_obj = bpy.data.objects.new("__SimEditor_CamFill__", fill_data)
    fill_obj.parent = cam_obj
    fill_obj.location = Vector((0.2, 0.3, 0.2))
    scene.collection.objects.link(fill_obj)

    if args["mark_hit"] and hit is not None:
        ref_dist = (args["cam_pos"] - hit).length if args["cam_pos"] is not None else max(1.5, obj_radius * 2.0)
        marker_radius = max(0.015, min(0.06, ref_dist * 0.012))
        add_hit_marker(scene, hit, marker_radius)

    rendered = []

    # 1. User POV shot (exact user camera if available, else eye-level facing hit along normal)
    pov_path = os.path.join(args["out_dir"], f"{args['prefix']}-pov.jpg")
    if args["cam_pos"] is not None:
        pov_pos = args["cam_pos"]
        if (focus - pov_pos).length > 0.15:
            pov_target = focus
        elif args["cam_fwd"] is not None:
            pov_target = pov_pos + args["cam_fwd"] * 2.0
        else:
            pov_target = obj_center
    else:
        out_dir = normal.normalized() if (normal is not None and normal.length > 1e-4) else Vector((0.0, -1.0, 0.2)).normalized()
        horiz = Vector((out_dir.x, out_dir.y, 0.0))
        if horiz.length < 0.2:
            horiz = Vector((0.0, -1.0, 0.0))
        horiz.normalize()
        dist = max(1.6, min(5.5, obj_radius * 2.2))
        pov_pos = focus + horiz * dist + Vector((0.0, 0.0, max(0.35, min(1.2, obj_radius * 0.4))))
        pov_target = focus

    look_at(cam_obj, pov_pos, pov_target)
    scene.render.filepath = pov_path
    bpy.ops.render.render(write_still=True)
    rendered.append({"view": "pov", "path": pov_path})

    # 2. Elevated 3/4 context overview framing the target object and its surroundings
    overview_path = os.path.join(args["out_dir"], f"{args['prefix']}-overview.jpg")
    view_dir = pov_pos - focus
    view_horiz = Vector((view_dir.x, view_dir.y, 0.0))
    if view_horiz.length < 0.1:
        view_horiz = Vector((1.0, -1.0, 0.0))
    view_horiz.normalize()
    # Rotate ~35 degrees sideways and lift for a clear 3/4 spatial overview
    angle = math.radians(35.0)
    cos_a, sin_a = math.cos(angle), math.sin(angle)
    rot_horiz = Vector((
        view_horiz.x * cos_a - view_horiz.y * sin_a,
        view_horiz.x * sin_a + view_horiz.y * cos_a,
        0.0,
    )).normalized()

    ov_dist = max(2.8, min(9.0, obj_radius * 3.0))
    ov_pos = obj_center + rot_horiz * ov_dist + Vector((0.0, 0.0, max(1.4, ov_dist * 0.55)))
    cam_data.lens = 24.0
    look_at(cam_obj, ov_pos, obj_center)
    scene.render.filepath = overview_path
    bpy.ops.render.render(write_still=True)
    rendered.append({"view": "overview", "path": overview_path})

    print("SIMEDITOR_VIEWS_JSON:" + json.dumps({"views": rendered}))


if __name__ == "__main__":
    main()
