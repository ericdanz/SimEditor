"""Export any .blend file to a WebXR-ready .glb file.

Usage via npm:
  npm run scene:export -- scenes/starter.blend
  npm run scene:export -- /path/to/my_scene.blend public/scenes/active.glb
  npm run scene:export -- /path/to/my_scene.blend --include-lights
"""

import os
import sys
import bpy


def parse_args():
    argv = sys.argv
    if "--" in argv:
        user_args = argv[argv.index("--") + 1 :]
    else:
        user_args = []

    include_lights = "--include-lights" in user_args
    positional = [arg for arg in user_args if not arg.startswith("--")]

    if not positional:
        print("Usage: npm run scene:export -- <input.blend> [output.glb] [--include-lights]")
        sys.exit(1)

    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    input_blend = os.path.abspath(positional[0])
    output_glb = (
        os.path.abspath(positional[1])
        if len(positional) > 1
        else os.path.join(repo_root, "public", "scenes", "active.glb")
    )
    return input_blend, output_glb, include_lights


def main():
    input_blend, output_glb, include_lights = parse_args()

    if not os.path.exists(input_blend):
        print(f"[SimEditor] Error: Blender file not found: {input_blend}")
        sys.exit(1)

    os.makedirs(os.path.dirname(output_glb), exist_ok=True)

    bpy.ops.wm.open_mainfile(filepath=input_blend)
    bpy.ops.export_scene.gltf(
        filepath=output_glb,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_extras=True,
        export_materials="EXPORT",
        export_lights=include_lights,
    )
    print(f"[SimEditor] Exported {input_blend} -> {output_glb}")


if __name__ == "__main__":
    main()
