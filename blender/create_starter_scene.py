"""Generate a starter architectural studio scene (.blend + .glb) via Blender CLI.

All dimensions are in real-world meters (1 Blender unit = 1 meter) so the scene
feels natural at 1:1 scale when walking around in Meta Quest 3 or Apple Vision Pro.
"""

import math
import os
import sys
import bpy

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from scene_utils import export_glb_and_manifest


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_material(
    name: str,
    color: tuple[float, float, float, float],
    roughness: float = 0.5,
    metallic: float = 0.0,
    emission: tuple[float, float, float, float] | None = None,
    emission_strength: float = 0.0,
):
    mat = bpy.data.materials.new(name=name)
    if mat.node_tree is None:
        mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = mat.node_tree.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emission is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = emission
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def assign_material(obj, mat):
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)


def tag_object(obj, sim_id: str, category: str):
    obj["sim_id"] = sim_id
    obj["sim_category"] = category


def add_box(
    name: str,
    sim_id: str,
    category: str,
    size: tuple[float, float, float],
    center: tuple[float, float, float],
    material,
    rotation_z: float = 0.0,
):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=center, rotation=(0.0, 0.0, rotation_z))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    assign_material(obj, material)
    tag_object(obj, sim_id, category)
    return obj


def add_cylinder(
    name: str,
    sim_id: str,
    category: str,
    radius: float,
    depth: float,
    center: tuple[float, float, float],
    material,
    vertices: int = 32,
):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=vertices, radius=radius, depth=depth, location=center
    )
    obj = bpy.context.active_object
    obj.name = name
    bpy.ops.object.shade_smooth()
    assign_material(obj, material)
    tag_object(obj, sim_id, category)
    return obj


def build_starter_scene():
    clear_scene()

    # Materials
    mat_floor = make_material("Floor_Oak", (0.36, 0.27, 0.19, 1.0), roughness=0.58)
    mat_rug = make_material("Rug_Slate", (0.16, 0.20, 0.26, 1.0), roughness=0.92)
    mat_wall = make_material("Wall_Plaster", (0.86, 0.85, 0.82, 1.0), roughness=0.82)
    mat_trim = make_material("Trim_Charcoal", (0.12, 0.13, 0.15, 1.0), roughness=0.45)
    mat_wood_dark = make_material("Wood_Walnut", (0.18, 0.11, 0.07, 1.0), roughness=0.42)
    mat_steel = make_material("Metal_BrushedSteel", (0.72, 0.74, 0.77, 1.0), roughness=0.28, metallic=0.88)
    mat_brass = make_material("Metal_Brass", (0.83, 0.64, 0.27, 1.0), roughness=0.26, metallic=0.92)
    mat_ceramic = make_material("Ceramic_Terracotta", (0.68, 0.27, 0.17, 1.0), roughness=0.32)
    mat_fabric = make_material("Fabric_Sage", (0.28, 0.42, 0.35, 1.0), roughness=0.85)
    mat_lamp_shade = make_material(
        "Lamp_WarmShade",
        (0.96, 0.91, 0.80, 1.0),
        roughness=0.65,
        emission=(1.0, 0.86, 0.62, 1.0),
        emission_strength=1.4,
    )
    mat_pedestal = make_material("Pedestal_Stone", (0.78, 0.77, 0.75, 1.0), roughness=0.72)
    mat_book_blue = make_material("Book_Cobalt", (0.13, 0.28, 0.56, 1.0), roughness=0.65)
    mat_book_ochre = make_material("Book_Ochre", (0.76, 0.54, 0.14, 1.0), roughness=0.65)
    mat_book_crimson = make_material("Book_Crimson", (0.58, 0.14, 0.18, 1.0), roughness=0.65)
    mat_art_canvas = make_material("Art_TealCanvas", (0.14, 0.43, 0.49, 1.0), roughness=0.6)

    # 1. Architecture (Floor + 2 gallery walls, open on +X and -Y for an airy VR studio)
    add_box("Studio_Floor", "studio_floor", "architecture", (8.0, 8.0, 0.08), (0.0, 0.0, -0.04), mat_floor)
    add_box("Studio_Rug", "studio_rug", "decor", (3.6, 2.8, 0.015), (0.0, 0.4, 0.0075), mat_rug)
    add_box("Studio_BackWall", "studio_back_wall", "architecture", (8.0, 0.18, 3.2), (0.0, 3.91, 1.6), mat_wall)
    add_box("Studio_LeftWall", "studio_left_wall", "architecture", (0.18, 8.0, 3.2), (-3.91, 0.0, 1.6), mat_wall)
    add_box("BackWall_Baseboard", "back_baseboard", "architecture", (8.0, 0.04, 0.14), (0.0, 3.80, 0.07), mat_trim)
    add_box("LeftWall_Baseboard", "left_baseboard", "architecture", (0.04, 8.0, 0.14), (-3.80, 0.0, 0.07), mat_trim)

    # 2. Central Workbench Table (0.76m tall, 1.6m wide, 0.85m deep)
    table_y = 0.65
    add_box("Workbench_Top", "workbench_top", "furniture", (1.6, 0.85, 0.06), (0.0, table_y, 0.73), mat_wood_dark)
    for idx, (lx, ly) in enumerate([(-0.72, -0.35), (0.72, -0.35), (-0.72, 0.35), (0.72, 0.35)], start=1):
        add_box(
            f"Workbench_Leg_{idx}",
            f"workbench_leg_{idx}",
            "furniture",
            (0.05, 0.05, 0.70),
            (lx, table_y + ly, 0.35),
            mat_trim,
        )

    # 3. Ceramic Vase & Display Cube on the Workbench
    add_cylinder("Ceramic_Vase", "ceramic_vase", "prop", 0.11, 0.32, (-0.38, table_y + 0.05, 0.92), mat_ceramic)
    add_box("Prototype_Block", "prototype_block", "prop", (0.22, 0.22, 0.22), (0.34, table_y - 0.04, 0.87), mat_steel, rotation_z=math.radians(22))

    # 4. Accent Chair beside the table
    chair_x, chair_y = -1.35, 0.15
    chair_rot = math.radians(-28)
    add_box("Accent_Chair_Seat", "accent_chair_seat", "furniture", (0.56, 0.54, 0.09), (chair_x, chair_y, 0.45), mat_fabric, rotation_z=chair_rot)
    add_box("Accent_Chair_Back", "accent_chair_back", "furniture", (0.56, 0.09, 0.48), (chair_x - 0.11, chair_y + 0.21, 0.71), mat_fabric, rotation_z=chair_rot)
    add_cylinder("Accent_Chair_Base", "accent_chair_base", "furniture", 0.04, 0.40, (chair_x, chair_y, 0.20), mat_trim)
    add_cylinder("Accent_Chair_Foot", "accent_chair_foot", "furniture", 0.24, 0.03, (chair_x, chair_y, 0.015), mat_trim)

    # 5. Sculpture Pedestal + Brass Torus Knot / Torus on the right
    ped_x, ped_y = 2.05, 1.35
    add_box("Display_Pedestal", "display_pedestal", "furniture", (0.58, 0.58, 1.02), (ped_x, ped_y, 0.51), mat_pedestal)
    bpy.ops.mesh.primitive_torus_add(
        major_radius=0.22,
        minor_radius=0.065,
        major_segments=48,
        minor_segments=24,
        location=(ped_x, ped_y, 1.28),
        rotation=(math.radians(55), math.radians(15), 0.0),
    )
    sculpture = bpy.context.active_object
    sculpture.name = "Sculpture_Torus"
    bpy.ops.object.shade_smooth()
    assign_material(sculpture, mat_brass)
    tag_object(sculpture, "sculpture_torus", "art")

    # 6. Standing Floor Lamp in the back-left corner
    lamp_x, lamp_y = -2.75, 2.75
    add_cylinder("Floor_Lamp_Base", "floor_lamp_base", "lighting", 0.22, 0.03, (lamp_x, lamp_y, 0.015), mat_trim)
    add_cylinder("Floor_Lamp_Pole", "floor_lamp_pole", "lighting", 0.02, 1.65, (lamp_x, lamp_y, 0.84), mat_brass)
    add_cylinder("Floor_Lamp_Shade", "floor_lamp_shade", "lighting", 0.24, 0.34, (lamp_x, lamp_y, 1.72), mat_lamp_shade)

    # 7. Bookshelf along the back wall with colorful books
    shelf_x, shelf_y = 0.0, 3.55
    add_box("Bookshelf_LeftSide", "bookshelf_left", "furniture", (0.05, 0.38, 1.90), (shelf_x - 0.85, shelf_y, 0.95), mat_wood_dark)
    add_box("Bookshelf_RightSide", "bookshelf_right", "furniture", (0.05, 0.38, 1.90), (shelf_x + 0.85, shelf_y, 0.95), mat_wood_dark)
    for level_idx, z_height in enumerate([0.08, 0.56, 1.04, 1.52, 1.88], start=1):
        add_box(
            f"Bookshelf_Plank_{level_idx}",
            f"bookshelf_plank_{level_idx}",
            "furniture",
            (1.70, 0.38, 0.04),
            (shelf_x, shelf_y, z_height),
            mat_wood_dark,
        )

    add_box("Book_Stack_Cobalt", "book_cobalt", "prop", (0.07, 0.24, 0.30), (shelf_x - 0.55, shelf_y, 1.21), mat_book_blue)
    add_box("Book_Stack_Ochre", "book_ochre", "prop", (0.06, 0.23, 0.27), (shelf_x - 0.47, shelf_y, 1.195), mat_book_ochre)
    add_box("Book_Stack_Crimson", "book_crimson", "prop", (0.08, 0.25, 0.32), (shelf_x - 0.39, shelf_y, 1.22), mat_book_crimson)
    add_box("Book_Flat_Ochre", "book_flat_ochre", "prop", (0.28, 0.22, 0.06), (shelf_x + 0.42, shelf_y, 0.61), mat_book_ochre)

    # 8. Framed Wall Art on the left wall
    add_box("Wall_Art_Frame", "wall_art_frame", "art", (0.06, 1.50, 1.05), (-3.79, 0.65, 1.62), mat_trim)
    add_box("Wall_Art_Canvas", "wall_art_canvas", "art", (0.03, 1.38, 0.93), (-3.76, 0.65, 1.62), mat_art_canvas)

    # Save starter.blend template, active.blend working copy, and export .glb + manifest
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    starter_blend = os.path.join(repo_root, "scenes", "starter.blend")
    active_blend = os.path.join(repo_root, "scenes", "active.blend")
    glb_path = os.path.join(repo_root, "public", "scenes", "active.glb")
    manifest_path = os.path.join(repo_root, "scenes", "scene_manifest.json")

    os.makedirs(os.path.dirname(starter_blend), exist_ok=True)
    os.makedirs(os.path.dirname(glb_path), exist_ok=True)

    bpy.ops.wm.save_as_mainfile(filepath=starter_blend)
    bpy.ops.wm.save_as_mainfile(filepath=active_blend)
    export_glb_and_manifest(glb_path, manifest_path, include_lights=False)

    print(f"[SimEditor] Saved Blender template: {starter_blend}")
    print(f"[SimEditor] Saved active scene:     {active_blend}")
    print(f"[SimEditor] Exported WebXR GLB:     {glb_path}")
    print(f"[SimEditor] Exported manifest:      {manifest_path}")


if __name__ == "__main__":
    build_starter_scene()
