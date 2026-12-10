"""Reusable, safe Blender 5.2 (bpy) helper primitives injected into SimEditor patches.

All functions here are exposed directly in the patch execution namespace by
blender/apply_patch.py so generated scripts can reliably locate objects,
measure world bounding boxes, align geometry, and edit GLB-compatible materials.
"""

from __future__ import annotations

import re
import bpy
from mathutils import Vector


def normalize_name(name: str | None) -> str:
    """Normalize an object name so glTF-sanitized underscores match Blender spaces."""
    if not name:
        return ""
    return re.sub(r"[\s_]+", " ", str(name)).strip().lower()


def find_obj(name: str | None = None, sim_id: str | None = None):
    """Find a Blender object by exact name, sim_id custom property, or normalized name."""
    if name:
        exact = bpy.data.objects.get(name)
        if exact is not None:
            return exact

    if sim_id:
        for obj in bpy.data.objects:
            if obj.get("sim_id") == sim_id:
                return obj

    if name:
        target_norm = normalize_name(name)
        if target_norm:
            for obj in bpy.data.objects:
                if normalize_name(obj.name) == target_norm:
                    return obj

    return None


def find_siblings(obj, include_self: bool = True) -> list:
    """Return mesh objects sharing the same parent or name prefix (e.g. 'Bay | ...' or 'Accent_Chair_*')."""
    if obj is None:
        return []

    results = {}
    if include_self:
        results[obj.name] = obj

    # 1. Siblings under the same parent
    if obj.parent is not None:
        for child in obj.parent.children:
            if child.type == "MESH" and not child.hide_viewport:
                results[child.name] = child

    # 2. Objects sharing the same leading group prefix before '|' or '_'
    prefix = ""
    if "|" in obj.name:
        prefix = normalize_name(obj.name.split("|", 1)[0])
    elif "_" in obj.name:
        parts = obj.name.split("_")
        if len(parts) >= 2:
            prefix = normalize_name("_".join(parts[:2]))

    if len(prefix) >= 3:
        for other in bpy.data.objects:
            if other.type != "MESH" or other.hide_viewport:
                continue
            other_norm = normalize_name(other.name)
            if other_norm.startswith(prefix):
                results[other.name] = other

    return list(results.values())


def world_bbox(obj):
    """Compute world-space bounding box of an object using its evaluated geometry.

    Returns (min_vec, max_vec, center_vec, size_vec) as mathutils.Vector instances.
    """
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(depsgraph)
    corners = [eval_obj.matrix_world @ Vector(corner) for corner in eval_obj.bound_box]
    min_v = Vector((
        min(c.x for c in corners),
        min(c.y for c in corners),
        min(c.z for c in corners),
    ))
    max_v = Vector((
        max(c.x for c in corners),
        max(c.y for c in corners),
        max(c.z for c in corners),
    ))
    center_v = (min_v + max_v) * 0.5
    size_v = max_v - min_v
    return min_v, max_v, center_v, size_v


def move_world_delta(obj, delta_world):
    """Shift an object by a world-space delta vector, respecting any parent transform."""
    delta = Vector(delta_world)
    if obj.parent is None:
        obj.location = obj.location + delta
    else:
        bpy.context.view_layer.update()
        inv_parent_rot_scale = obj.parent.matrix_world.to_3x3().inverted_safe()
        obj.location = obj.location + (inv_parent_rot_scale @ delta)
    bpy.context.view_layer.update()


def place_on_z(obj, target_z: float):
    """Shift an object vertically so its world-space bottom (min Z) rests at target_z."""
    min_v, _, _, _ = world_bbox(obj)
    dz = float(target_z) - min_v.z
    move_world_delta(obj, Vector((0.0, 0.0, dz)))
    return dz


def scale_keep_bottom(obj, sx: float, sy: float | None = None, sz: float | None = None):
    """Multiply obj.scale by (sx, sy, sz) while keeping its world-space bottom Z fixed."""
    if sy is None:
        sy = sx
    if sz is None:
        sz = sx
    old_min, _, _, _ = world_bbox(obj)
    obj.scale = Vector((obj.scale.x * sx, obj.scale.y * sy, obj.scale.z * sz))
    bpy.context.view_layer.update()
    new_min, _, _, _ = world_bbox(obj)
    move_world_delta(obj, Vector((0.0, 0.0, old_min.z - new_min.z)))


def make_unique_material(obj, slot: int = 0, name: str | None = None):
    """Ensure obj has a non-shared Principled BSDF material at the given material slot."""
    if obj.data is None or not hasattr(obj.data, "materials"):
        raise ValueError(f"Object '{obj.name}' does not support materials")

    mats = obj.data.materials
    if len(mats) <= slot or mats[slot] is None:
        mat = create_material(name or f"{obj.name}_Mat", (0.5, 0.5, 0.5, 1.0))
        while len(mats) <= slot:
            mats.append(None)
        mats[slot] = mat
        return mat

    mat = mats[slot]
    if mat.users > 1:
        mat = mat.copy()
        if name:
            mat.name = name
        mats[slot] = mat
    return mat


def _clear_input_links(node_tree, socket):
    for link in list(socket.links):
        node_tree.links.remove(link)


def set_pbr(
    mat,
    base_color=None,
    roughness: float | None = None,
    metallic: float | None = None,
    emission_color=None,
    emission_strength: float | None = None,
    clear_links: bool = True,
):
    """Set GLB-compatible Principled BSDF inputs on a material.

    When clear_links=True (default), disconnects any incoming texture/procedural links
    on the inputs being modified so the new values actually take effect and export to GLB.
    """
    if mat.node_tree is None:
        mat.use_nodes = True

    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        out = nt.nodes.get("Material Output") or nt.nodes.new("ShaderNodeOutputMaterial")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if base_color is not None and "Base Color" in bsdf.inputs:
        rgba = tuple(base_color) if len(base_color) == 4 else (*base_color, 1.0)
        sock = bsdf.inputs["Base Color"]
        if clear_links:
            _clear_input_links(nt, sock)
        sock.default_value = rgba
        mat.diffuse_color = rgba

    if roughness is not None and "Roughness" in bsdf.inputs:
        sock = bsdf.inputs["Roughness"]
        if clear_links:
            _clear_input_links(nt, sock)
        sock.default_value = float(roughness)

    if metallic is not None and "Metallic" in bsdf.inputs:
        sock = bsdf.inputs["Metallic"]
        if clear_links:
            _clear_input_links(nt, sock)
        sock.default_value = float(metallic)

    if emission_color is not None and "Emission Color" in bsdf.inputs:
        rgba = tuple(emission_color) if len(emission_color) == 4 else (*emission_color, 1.0)
        sock = bsdf.inputs["Emission Color"]
        if clear_links:
            _clear_input_links(nt, sock)
        sock.default_value = rgba

    if emission_strength is not None and "Emission Strength" in bsdf.inputs:
        sock = bsdf.inputs["Emission Strength"]
        if clear_links:
            _clear_input_links(nt, sock)
        sock.default_value = float(emission_strength)

    return mat


def create_material(
    name: str,
    base_color=(0.5, 0.5, 0.5, 1.0),
    roughness: float = 0.5,
    metallic: float = 0.0,
    emission_color=None,
    emission_strength: float = 0.0,
):
    """Create a clean GLB-compatible Principled BSDF material."""
    mat = bpy.data.materials.new(name=name)
    if mat.node_tree is None:
        mat.use_nodes = True
    return set_pbr(
        mat,
        base_color=base_color,
        roughness=roughness,
        metallic=metallic,
        emission_color=emission_color,
        emission_strength=emission_strength,
        clear_links=True,
    )
