"""Export any .blend file to a WebXR-ready .glb file + scene_manifest.json + active.meta.json.

Also localizes linked libraries and updates scenes/active.blend (unless --no-copy-active
is passed) so subsequent Astra edits can modify any object cleanly.

Usage via npm:
  npm run scene:export -- scenes/starter.blend
  npm run scene:export -- /path/to/my_scene.blend public/scenes/active.glb
  npm run scene:export -- /path/to/my_scene.blend --include-lights
"""

import os
import sys
import bpy

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from scene_utils import export_glb_and_manifest, make_scene_self_contained


def parse_args():
    argv = sys.argv
    user_args = argv[argv.index("--") + 1 :] if "--" in argv else []

    include_lights = "--include-lights" in user_args
    no_copy_active = "--no-copy-active" in user_args
    positional = [arg for arg in user_args if not arg.startswith("--")]

    if not positional:
        print("Usage: npm run scene:export -- <input.blend> [output.glb] [--include-lights]")
        sys.exit(1)

    repo_root = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
    input_blend = os.path.abspath(positional[0])
    output_glb = (
        os.path.abspath(positional[1])
        if len(positional) > 1
        else os.path.join(repo_root, "public", "scenes", "active.glb")
    )
    active_blend = os.path.join(repo_root, "scenes", "active.blend")
    manifest_path = os.path.join(repo_root, "scenes", "scene_manifest.json")
    return input_blend, output_glb, active_blend, manifest_path, include_lights, no_copy_active


def main():
    input_blend, output_glb, active_blend, manifest_path, include_lights, no_copy_active = (
        parse_args()
    )

    if not os.path.exists(input_blend):
        print(f"[SimEditor] Error: Blender file not found: {input_blend}")
        sys.exit(1)

    os.makedirs(os.path.dirname(output_glb), exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=input_blend)

    if not no_copy_active and os.path.abspath(input_blend) != os.path.abspath(active_blend):
        make_scene_self_contained()
        bpy.ops.wm.save_as_mainfile(filepath=active_blend)

    export_glb_and_manifest(output_glb, manifest_path, include_lights=include_lights)
    print(f"[SimEditor] Exported {input_blend} -> {output_glb}")


if __name__ == "__main__":
    main()
