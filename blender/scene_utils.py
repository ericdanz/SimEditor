"""Shared Blender export, localization, spawn detection, and manifest utilities."""

import json
import math
import os
import bpy
from mathutils import Vector


def _round_vec(values, digits=4):
    return [round(float(v), digits) for v in values]


def make_scene_self_contained():
    """Convert linked library data into local editable data inside the active .blend."""
    try:
        bpy.ops.file.make_paths_absolute()
    except Exception:
        pass

    if bpy.data.libraries:
        try:
            bpy.ops.object.make_local(type="ALL")
        except Exception:
            pass
        for collection_attr in (
            "collections",
            "objects",
            "meshes",
            "materials",
            "node_groups",
            "images",
        ):
            data_block_coll = getattr(bpy.data, collection_attr, None)
            if not data_block_coll:
                continue
            for datablock in list(data_block_coll):
                if getattr(datablock, "library", None) is not None:
                    try:
                        datablock.make_local()
                    except Exception:
                        pass


def compute_spawn_meta() -> dict:
    """Derive an eye-level VR/desktop spawn pose in Three.js Y-up coordinates."""
    cameras = [o for o in bpy.data.objects if o.type == "CAMERA"]
    chosen = None

    # Prefer an explicit aisle / eye-level inspection camera if the scene has one
    for cam in cameras:
        lower = cam.name.lower()
        if "aisle eye" in lower or "eye" in lower or "spawn" in lower:
            chosen = cam
            break

    if chosen is None:
        # Otherwise prefer a human-height camera (0.8m <= z <= 2.4m)
        eye_cams = [c for c in cameras if 0.8 <= c.matrix_world.translation.z <= 2.4]
        if eye_cams:
            chosen = eye_cams[0]
        elif bpy.context.scene.camera is not None:
            chosen = bpy.context.scene.camera

    if chosen is not None:
        pos_b = chosen.matrix_world.translation
        fwd_b = (chosen.matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))).normalized()

        # Blender (X, Y, Z) -> Three.js Y-up (X, Z, -Y)
        fwd_t = Vector((fwd_b.x, fwd_b.z, -fwd_b.y))
        horiz = Vector((fwd_t.x, 0.0, fwd_t.z))
        yaw = math.atan2(-horiz.x, -horiz.z) if horiz.length > 1e-4 else 0.0

        # Floor Y=0 for XR rig; keep camera height for desktop preview
        xr_pos = [round(pos_b.x, 3), 0.0, round(-pos_b.y, 3)]
        desktop_pos = [round(pos_b.x, 3), round(max(1.2, pos_b.z), 3), round(-pos_b.y, 3)]
        target_t = Vector(desktop_pos) + fwd_t * 3.5
        desktop_target = [round(target_t.x, 3), round(target_t.y, 3), round(target_t.z, 3)]

        return {
            "source": chosen.name,
            "xrPosition": xr_pos,
            "xrYawRad": round(yaw, 4),
            "desktopPosition": desktop_pos,
            "desktopTarget": desktop_target,
        }

    # Default starter studio spawn
    return {
        "source": "default",
        "xrPosition": [0.0, 0.0, 2.3],
        "xrYawRad": 0.0,
        "desktopPosition": [0.0, 1.65, 2.9],
        "desktopTarget": [0.0, 0.9, -0.6],
    }


def _describe_material(mat) -> dict:
    mat_info = {"name": mat.name, "users": mat.users}
    if mat.node_tree:
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        if bsdf is None:
            bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf:
            if "Base Color" in bsdf.inputs:
                sock = bsdf.inputs["Base Color"]
                mat_info["base_color_rgba"] = _round_vec(sock.default_value, 3)
                if sock.is_linked:
                    src = sock.links[0].from_node
                    mat_info["base_color_linked"] = src.type
            if "Roughness" in bsdf.inputs:
                sock = bsdf.inputs["Roughness"]
                mat_info["roughness"] = round(float(sock.default_value), 3)
                if sock.is_linked:
                    mat_info["roughness_linked"] = sock.links[0].from_node.type
            if "Metallic" in bsdf.inputs:
                sock = bsdf.inputs["Metallic"]
                mat_info["metallic"] = round(float(sock.default_value), 3)
                if sock.is_linked:
                    mat_info["metallic_linked"] = sock.links[0].from_node.type
            if "Emission Strength" in bsdf.inputs:
                mat_info["emission_strength"] = round(
                    float(bsdf.inputs["Emission Strength"].default_value), 3
                )
            if "Normal" in bsdf.inputs and bsdf.inputs["Normal"].is_linked:
                mat_info["normal_linked"] = bsdf.inputs["Normal"].links[0].from_node.type

        image_textures = []
        non_trivial_nodes = set()
        for node in mat.node_tree.nodes:
            if node.type not in ("BSDF_PRINCIPLED", "OUTPUT_MATERIAL"):
                non_trivial_nodes.add(node.type)
            if node.type == "TEX_IMAGE" and getattr(node, "image", None) is not None:
                image_textures.append(node.image.name)
        if non_trivial_nodes:
            mat_info["shader_nodes"] = sorted(non_trivial_nodes)
        if image_textures:
            mat_info["image_textures"] = sorted(set(image_textures))
    return mat_info


def extract_scene_manifest() -> dict:
    """Build a JSON manifest of all visible mesh objects, collections, and PBR materials."""
    objects = []
    hidden_meshes = []
    collection_bounds = {}
    depsgraph = bpy.context.evaluated_depsgraph_get()

    for obj in sorted(bpy.data.objects, key=lambda o: o.name):
        if obj.type != "MESH":
            continue
        if obj.hide_viewport:
            hidden_meshes.append(obj.name)
            continue

        eval_obj = obj.evaluated_get(depsgraph)
        world_corners = [eval_obj.matrix_world @ Vector(corner) for corner in eval_obj.bound_box]
        min_x = min(c.x for c in world_corners)
        min_y = min(c.y for c in world_corners)
        min_z = min(c.z for c in world_corners)
        max_x = max(c.x for c in world_corners)
        max_y = max(c.y for c in world_corners)
        max_z = max(c.z for c in world_corners)

        center_b = Vector(((min_x + max_x) / 2.0, (min_y + max_y) / 2.0, (min_z + max_z) / 2.0))
        three_center = [center_b.x, center_b.z, -center_b.y]

        materials = [_describe_material(mat) for mat in obj.data.materials if mat is not None]
        collections = [c.name for c in obj.users_collection]

        for col_name in collections:
            entry = collection_bounds.get(col_name)
            if entry is None:
                collection_bounds[col_name] = {
                    "name": col_name,
                    "object_count": 1,
                    "min": [min_x, min_y, min_z],
                    "max": [max_x, max_y, max_z],
                }
            else:
                entry["object_count"] += 1
                entry["min"] = [
                    min(entry["min"][0], min_x),
                    min(entry["min"][1], min_y),
                    min(entry["min"][2], min_z),
                ]
                entry["max"] = [
                    max(entry["max"][0], max_x),
                    max(entry["max"][1], max_y),
                    max(entry["max"][2], max_z),
                ]

        obj_entry = {
            "name": obj.name,
            "sim_id": obj.get("sim_id"),
            "sim_category": obj.get("sim_category"),
            "parent": obj.parent.name if obj.parent else None,
            "collections": collections,
            "blender_location": _round_vec(obj.location),
            "world_location": _round_vec(eval_obj.matrix_world.translation),
            "blender_rotation_deg": _round_vec([r * 57.2957795 for r in obj.rotation_euler], 2),
            "blender_scale": _round_vec(obj.scale),
            "dimensions": _round_vec([max_x - min_x, max_y - min_y, max_z - min_z]),
            "world_bbox_min": _round_vec([min_x, min_y, min_z]),
            "world_bbox_max": _round_vec([max_x, max_y, max_z]),
            "three_world_center": _round_vec(three_center),
            "vertex_count": len(obj.data.vertices),
            "materials": materials,
        }
        if obj.modifiers:
            obj_entry["modifiers"] = [m.type for m in obj.modifiers]
        objects.append(obj_entry)

    collections_summary = [
        {
            "name": info["name"],
            "object_count": info["object_count"],
            "world_bbox_min": _round_vec(info["min"], 3),
            "world_bbox_max": _round_vec(info["max"], 3),
        }
        for info in sorted(collection_bounds.values(), key=lambda c: c["name"])
    ]

    manifest = {
        "coordinate_system": "Blender Z-up (1 unit = 1 meter; X right, Y forward, Z up). Three.js (tx, ty, tz) maps to Blender (tx, -tz, ty).",
        "object_count": len(objects),
        "collections": collections_summary,
        "objects": objects,
    }
    if hidden_meshes:
        manifest["hidden_object_count"] = len(hidden_meshes)
        manifest["hidden_objects_sample"] = hidden_meshes[:40]
    return manifest


def _tag_exact_blender_names():
    """Record exact Blender object names in custom properties so glTF export preserves them."""
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            try:
                obj["sim_blender_name"] = obj.name
            except Exception:
                pass


def export_glb_and_manifest(
    glb_path: str,
    manifest_path: str,
    include_lights: bool = False,
    meta_path: str | None = None,
):
    os.makedirs(os.path.dirname(glb_path), exist_ok=True)
    os.makedirs(os.path.dirname(manifest_path), exist_ok=True)

    _tag_exact_blender_names()

    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_extras=True,
        export_materials="EXPORT",
        export_lights=include_lights,
        use_visible=True,
    )

    manifest = extract_scene_manifest()
    with open(manifest_path, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2)
        fh.write("\n")

    if meta_path is None:
        base, _ = os.path.splitext(glb_path)
        meta_path = f"{base}.meta.json"
    os.makedirs(os.path.dirname(meta_path), exist_ok=True)
    meta = {
        "spawn": compute_spawn_meta(),
        "objectCount": manifest["object_count"],
    }
    with open(meta_path, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=2)
        fh.write("\n")
