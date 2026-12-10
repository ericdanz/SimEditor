"""Apply a generated bpy Python patch to scenes/active.blend and re-export active.glb.

Usage via npm:
  npm run scene:apply -- .history/patch-123.py
"""

import math
import os
import sys
import traceback
import bpy
import mathutils

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import sim_helpers
from scene_utils import export_glb_and_manifest


def parse_args():
    argv = sys.argv
    user_args = argv[argv.index("--") + 1 :] if "--" in argv else []
    include_lights = "--include-lights" in user_args
    positional = [arg for arg in user_args if not arg.startswith("--")]

    if not positional:
        print("Usage: npm run scene:apply -- <patch.py> [active.blend] [output.glb]")
        sys.exit(1)

    repo_root = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
    patch_path = os.path.abspath(positional[0])
    blend_path = (
        os.path.abspath(positional[1])
        if len(positional) > 1
        else os.path.join(repo_root, "scenes", "active.blend")
    )
    glb_path = (
        os.path.abspath(positional[2])
        if len(positional) > 2
        else os.path.join(repo_root, "public", "scenes", "active.glb")
    )
    manifest_path = os.path.join(repo_root, "scenes", "scene_manifest.json")
    return patch_path, blend_path, glb_path, manifest_path, include_lights


def main():
    patch_path, blend_path, glb_path, manifest_path, include_lights = parse_args()

    if not os.path.exists(patch_path):
        print(f"[SimEditor] Patch file not found: {patch_path}", file=sys.stderr)
        sys.exit(1)

    if not os.path.exists(blend_path):
        print(f"[SimEditor] Active blend file not found: {blend_path}", file=sys.stderr)
        sys.exit(1)

    bpy.ops.wm.open_mainfile(filepath=blend_path)

    with open(patch_path, "r", encoding="utf-8") as fh:
        patch_code = fh.read()

    exec_globals = {
        "__name__": "__simeditor_patch__",
        "bpy": bpy,
        "math": math,
        "mathutils": mathutils,
        "Vector": mathutils.Vector,
        "Euler": mathutils.Euler,
        "Matrix": mathutils.Matrix,
        "sim_helpers": sim_helpers,
        "normalize_name": sim_helpers.normalize_name,
        "find_obj": sim_helpers.find_obj,
        "find_siblings": sim_helpers.find_siblings,
        "world_bbox": sim_helpers.world_bbox,
        "move_world_delta": sim_helpers.move_world_delta,
        "place_on_z": sim_helpers.place_on_z,
        "scale_keep_bottom": sim_helpers.scale_keep_bottom,
        "make_unique_material": sim_helpers.make_unique_material,
        "set_pbr": sim_helpers.set_pbr,
        "create_material": sim_helpers.create_material,
    }

    try:
        exec(compile(patch_code, patch_path, "exec"), exec_globals)
    except Exception:
        print("[SimEditor] Patch execution failed:", file=sys.stderr)
        traceback.print_exc()
        sys.exit(2)

    bpy.context.view_layer.update()
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    export_glb_and_manifest(glb_path, manifest_path, include_lights=include_lights)
    print(f"[SimEditor] Applied patch {os.path.basename(patch_path)} -> {glb_path}")


if __name__ == "__main__":
    main()
