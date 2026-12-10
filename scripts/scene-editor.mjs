import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { findAmpBinary, findBlenderBinary } from './platform-utils.mjs';

export { findAmpBinary, findBlenderBinary };

const execFileAsync = promisify(execFile);

const REPO_ROOT = process.cwd();
const SCENES_DIR = path.join(REPO_ROOT, 'scenes');
const HISTORY_DIR = path.join(REPO_ROOT, '.history');
const REVISIONS_FILE = path.join(HISTORY_DIR, 'revisions.json');
const RESOLVED_FILE = path.join(HISTORY_DIR, 'resolved_notes.json');
const STARTER_BLEND = path.join(SCENES_DIR, 'starter.blend');
const ACTIVE_BLEND = path.join(SCENES_DIR, 'active.blend');
const MANIFEST_PATH = path.join(SCENES_DIR, 'scene_manifest.json');
const ACTIVE_GLB = path.join(REPO_ROOT, 'public', 'scenes', 'active.glb');
const APPLY_SCRIPT = path.join(REPO_ROOT, 'blender', 'apply_patch.py');
const EXPORT_SCRIPT = path.join(REPO_ROOT, 'blender', 'export_glb.py');
const RENDER_VIEWS_SCRIPT = path.join(REPO_ROOT, 'blender', 'render_views.py');

const DEFAULT_AMP_MODEL = process.env.SIMEDITOR_AMP_MODEL || 'openai/gpt-6-astra';
const DEFAULT_AMP_EFFORT = process.env.SIMEDITOR_AMP_EFFORT || 'medium';
const ENABLE_SCREENSHOTS = process.env.SIMEDITOR_SCREENSHOTS !== '0';
const ENABLE_VISUAL_VERIFY = process.env.SIMEDITOR_VISUAL_VERIFY !== '0';

let operationChain = Promise.resolve();

function serializeOp(fn) {
  const next = operationChain.then(fn, fn);
  operationChain = next.catch(() => {});
  return next;
}

function toPortableRepoPath(absPath) {
  return path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
}

function normalizeObjName(name) {
  if (!name || typeof name !== 'string') return '';
  return name.toLowerCase().replace(/[\s_]+/g, ' ').trim();
}

function threeToBlenderVec(vec) {
  if (!Array.isArray(vec) || vec.length < 3) return null;
  const [tx, ty, tz] = vec.map(Number);
  if (![tx, ty, tz].every(Number.isFinite)) return null;
  return [
    Number(tx.toFixed(4)),
    Number((-tz).toFixed(4)),
    Number(ty.toFixed(4)),
  ];
}

function resolveHistoryFile(storedPath) {
  if (!storedPath) return null;
  if (!path.isAbsolute(storedPath)) {
    const resolved = path.resolve(REPO_ROOT, storedPath);
    if (fs.existsSync(resolved)) return resolved;
  } else if (fs.existsSync(storedPath)) {
    return storedPath;
  }
  // Fallback for revisions.json entries created on another machine/OS
  const fallback = path.join(HISTORY_DIR, path.basename(storedPath));
  return fs.existsSync(fallback) ? fallback : null;
}

export function getEditorStatus() {
  const ampBin = findAmpBinary();
  const blenderBin = findBlenderBinary();
  const hasActiveBlend = fs.existsSync(ACTIVE_BLEND) || fs.existsSync(STARTER_BLEND);
  return {
    ready: Boolean(ampBin && blenderBin && hasActiveBlend),
    ampBin,
    blenderBin,
    model: DEFAULT_AMP_MODEL,
    effort: DEFAULT_AMP_EFFORT,
    screenshots: ENABLE_SCREENSHOTS,
    visualVerify: ENABLE_SCREENSHOTS && ENABLE_VISUAL_VERIFY,
    hasActiveBlend: fs.existsSync(ACTIVE_BLEND),
    hasManifest: fs.existsSync(MANIFEST_PATH),
    revisionsCount: readRevisions().filter((r) => !r.undone).length,
  };
}

export function readRevisions() {
  try {
    if (!fs.existsSync(REVISIONS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(REVISIONS_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeRevisions(revisions) {
  fs.mkdirSync(HISTORY_DIR, { recursive: true });
  fs.writeFileSync(REVISIONS_FILE, JSON.stringify(revisions, null, 2) + '\n', 'utf8');
}

export function archiveResolvedNote(note) {
  fs.mkdirSync(HISTORY_DIR, { recursive: true });
  let archived = [];
  try {
    if (fs.existsSync(RESOLVED_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(RESOLVED_FILE, 'utf8'));
      if (Array.isArray(parsed)) archived = parsed;
    }
  } catch {
    archived = [];
  }
  archived.push({
    ...note,
    status: 'resolved',
    resolvedAt: new Date().toISOString(),
  });
  fs.writeFileSync(RESOLVED_FILE, JSON.stringify(archived, null, 2) + '\n', 'utf8');
}

async function runBlenderScript(scriptPath, extraArgs = []) {
  const blenderBin = findBlenderBinary();
  if (!blenderBin) {
    throw new Error('Blender binary not found. Set BLENDER_BIN or install Blender.');
  }

  const args = ['--background', '--factory-startup', '--python', scriptPath, '--', ...extraArgs];
  const { stdout, stderr } = await execFileAsync(blenderBin, args, {
    cwd: REPO_ROOT,
    maxBuffer: 10 * 1024 * 1024,
  });
  return { stdout, stderr };
}

async function ensureActiveSceneAndManifest() {
  if (!fs.existsSync(ACTIVE_BLEND)) {
    if (!fs.existsSync(STARTER_BLEND)) {
      throw new Error('No active.blend or starter.blend found. Run "npm run scene:starter" first.');
    }
    fs.copyFileSync(STARTER_BLEND, ACTIVE_BLEND);
  }

  if (!fs.existsSync(MANIFEST_PATH)) {
    await runBlenderScript(EXPORT_SCRIPT, [ACTIVE_BLEND, ACTIVE_GLB, '--no-copy-active']);
  }
}

async function renderPreviewViews({
  blendPath,
  prefix,
  blenderHit,
  blenderNormal,
  blenderCamPos,
  blenderCamFwd,
  targetName,
  simId,
  markHit = false,
  logger,
}) {
  if (!ENABLE_SCREENSHOTS) return [];

  const args = [blendPath, HISTORY_DIR, prefix];
  if (blenderHit) args.push('--hit', blenderHit.join(','));
  if (blenderNormal) args.push('--normal', blenderNormal.join(','));
  if (blenderCamPos) args.push('--cam-pos', blenderCamPos.join(','));
  if (blenderCamFwd) args.push('--cam-fwd', blenderCamFwd.join(','));
  if (targetName) args.push('--target-name', targetName);
  if (simId) args.push('--sim-id', simId);
  if (markHit) args.push('--mark-hit');

  try {
    const { stdout } = await runBlenderScript(RENDER_VIEWS_SCRIPT, args);
    const marker = 'SIMEDITOR_VIEWS_JSON:';
    const line = stdout
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith(marker));
    if (!line) return [];
    const parsed = JSON.parse(line.slice(marker.length));
    if (!Array.isArray(parsed.views)) return [];
    return parsed.views.filter((v) => v && v.path && fs.existsSync(v.path));
  } catch (err) {
    logger?.warn?.(
      `[SimEditor] Preview render skipped (${prefix}): ${(err?.message || String(err)).split('\n')[0]}`
    );
    return [];
  }
}

function invokeAmp(prompt) {
  const ampBin = findAmpBinary();
  if (!ampBin) {
    return Promise.reject(new Error('Amp CLI not found. Expected at ~/.local/bin/amp or AMP_BIN.'));
  }

  const args = ['-x', '--model', DEFAULT_AMP_MODEL, '--no-ide', '--no-notifications', '--no-color'];
  if (DEFAULT_AMP_EFFORT) {
    args.push('--effort', DEFAULT_AMP_EFFORT);
  }
  if (process.env.SIMEDITOR_AMP_FAST === '1') {
    args.push('--fast');
  }

  return new Promise((resolve, reject) => {
    const child = spawn(ampBin, args, {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Amp CLI exited with code ${code}: ${(stderr || stdout).trim()}`));
        return;
      }
      resolve(stdout.trim());
    });

    child.stdin.end(prompt);
  });
}

function extractJsonObject(rawText) {
  const trimmed = rawText.trim();

  const tryParse = (str) => {
    try {
      const obj = JSON.parse(str);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        return obj;
      }
    } catch {
      // fall through
    }
    return null;
  };

  const direct = tryParse(trimmed);
  if (direct) return direct;

  const jsonFence = trimmed.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
  if (jsonFence) {
    const parsed = tryParse(jsonFence[1].trim());
    if (parsed) return parsed;
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const parsed = tryParse(trimmed.slice(firstBrace, lastBrace + 1));
    if (parsed) return parsed;
  }

  return null;
}

function parseModelPatchResponse(rawText) {
  const obj = extractJsonObject(rawText);
  if (obj && typeof obj.python === 'string') {
    return {
      summary:
        typeof obj.summary === 'string' && obj.summary.trim()
          ? obj.summary.trim()
          : 'Updated 3D scene',
      python: obj.python.trim(),
    };
  }

  // Fallback fenced ```python ... ``` block
  const pyFence = rawText.trim().match(/```python\s*\n([\s\S]*?)```/i);
  if (pyFence && pyFence[1].trim()) {
    return {
      summary: 'Applied Blender Python edit',
      python: pyFence[1].trim(),
    };
  }

  throw new Error(
    `Could not parse Blender Python patch from Astra response: ${rawText.trim().slice(0, 300)}`
  );
}

function parseVisualVerifyResponse(rawText) {
  const obj = extractJsonObject(rawText);
  if (!obj) return null;

  if (obj.ok === true) {
    return {
      ok: true,
      summary: typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : null,
    };
  }

  if (obj.ok === false && typeof obj.python === 'string' && obj.python.trim()) {
    return {
      ok: false,
      issue: typeof obj.issue === 'string' ? obj.issue.trim() : 'Visual refinement',
      summary: typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : null,
      python: obj.python.trim(),
    };
  }

  return null;
}

function buildFocusedManifest(rawManifestJson, note, blenderHit) {
  const fallbackName = note.blenderName || note.objectName;
  let manifest;
  try {
    manifest = JSON.parse(rawManifestJson);
  } catch {
    return { focusedManifestJson: rawManifestJson, resolvedTargetName: fallbackName };
  }

  const objects = Array.isArray(manifest.objects) ? manifest.objects : [];
  const targetNorm = normalizeObjName(note.blenderName || note.objectName);

  // Locate exact target object even when glTF converted spaces to underscores
  const exactTarget =
    objects.find((o) => note.blenderName && o.name === note.blenderName) ||
    objects.find((o) => o.name === note.objectName) ||
    objects.find((o) => note.simId && o.sim_id === note.simId) ||
    objects.find((o) => targetNorm && normalizeObjName(o.name) === targetNorm) ||
    null;

  const resolvedTargetName = exactTarget ? exactTarget.name : fallbackName;

  if (objects.length <= 45) {
    return { focusedManifestJson: rawManifestJson, resolvedTargetName };
  }

  const rawPrefix = resolvedTargetName.includes('|')
    ? resolvedTargetName.split('|')[0]
    : resolvedTargetName.split('_').slice(0, 2).join('_');
  const targetPrefix = normalizeObjName(rawPrefix);
  const targetParent = exactTarget?.parent || null;

  // Identify small/medium collections containing the target object
  const collectionSizes = new Map();
  if (Array.isArray(manifest.collections)) {
    for (const c of manifest.collections) {
      collectionSizes.set(c.name, c.object_count || 0);
    }
  }
  const targetSmallCollections = new Set(
    (exactTarget?.collections || []).filter((cName) => {
      const count = collectionSizes.get(cName) ?? 999;
      return count <= 25;
    })
  );

  const [hx, hy, hz] = blenderHit;
  const distSq = (obj) => {
    const loc =
      obj.world_bbox_min && obj.world_bbox_max
        ? [
            (obj.world_bbox_min[0] + obj.world_bbox_max[0]) / 2,
            (obj.world_bbox_min[1] + obj.world_bbox_max[1]) / 2,
            (obj.world_bbox_min[2] + obj.world_bbox_max[2]) / 2,
          ]
        : obj.world_location || obj.blender_location || [0, 0, 0];
    return (loc[0] - hx) ** 2 + (loc[1] - hy) ** 2 + (loc[2] - hz) ** 2;
  };

  const selected = new Map();
  if (exactTarget) {
    selected.set(exactTarget.name, exactTarget);
  }

  for (const obj of objects) {
    if (selected.has(obj.name)) continue;
    const isSameParent = targetParent && obj.parent === targetParent;
    const isSameCollection =
      targetSmallCollections.size > 0 &&
      Array.isArray(obj.collections) &&
      obj.collections.some((c) => targetSmallCollections.has(c));
    const isSiblingPrefix =
      targetPrefix.length >= 3 && normalizeObjName(obj.name).startsWith(targetPrefix);

    if (isSameParent || isSameCollection || isSiblingPrefix) {
      selected.set(obj.name, obj);
    }
  }

  const nearest = [...objects].sort((a, b) => distSq(a) - distSq(b)).slice(0, 28);
  for (const obj of nearest) {
    selected.set(obj.name, obj);
  }

  const focused = {
    coordinate_system: manifest.coordinate_system,
    total_scene_objects: objects.length,
    collections: manifest.collections || [],
    ...(manifest.hidden_object_count
      ? {
          hidden_object_count: manifest.hidden_object_count,
          hidden_objects_sample: manifest.hidden_objects_sample,
        }
      : {}),
    note: 'Showing target object, sibling/collection parts, and nearest neighbors. All collections and their bounding boxes are listed above; all other objects remain in bpy.data.objects.',
    objects: [...selected.values()].slice(0, 65),
  };
  return {
    focusedManifestJson: JSON.stringify(focused, null, 2),
    resolvedTargetName,
  };
}

function getRecentHistoryLines() {
  const recent = readRevisions()
    .filter((r) => !r.undone)
    .slice(-4);
  if (recent.length === 0) return '';
  const lines = recent.map(
    (r) => `- On "${r.objectName}": "${r.promptText}" -> ${r.summary}`
  );
  return `\nRECENT SCENE EDITS (for follow-up context):\n${lines.join('\n')}\n`;
}

function buildEditPrompt({
  note,
  manifestJson,
  blenderHit,
  blenderNormal,
  blenderCamPos,
  blenderCamFwd,
  blenderCamRight,
  beforeViews,
}) {
  const { focusedManifestJson, resolvedTargetName } = buildFocusedManifest(
    manifestJson,
    note,
    blenderHit
  );

  const hasScreenshots = Array.isArray(beforeViews) && beforeViews.length > 0;
  const screenshotSection = hasScreenshots
    ? `SCENE SCREENSHOTS (READ THESE FIRST):
Use your Read tool ONLY to inspect these preview image(s) before writing Python so you can see the target object, its actual textures/shape, open aisle space, and surroundings. The bright cyan sphere marks the exact clicked point.
${beforeViews.map((v) => `- ${v.view.toUpperCase()} view: ${v.path}`).join('\n')}
Do NOT read any other files, do NOT edit any files, and do NOT run shell commands.`
    : 'IMPORTANT: Do NOT use any tools, do NOT inspect or modify any files, and do NOT run shell commands.';

  const cameraLines = blenderCamPos
    ? `- User Camera Position (Blender Z-up meters): ${JSON.stringify(blenderCamPos)}
- User Look Direction (Forward unit vec): ${JSON.stringify(blenderCamFwd)}
- User Right Direction (Right unit vec): ${JSON.stringify(blenderCamRight)}`
    : '- User Camera Pose: not recorded';

  const recentHistory = getRecentHistoryLines();

  return `You are a Blender 5.2 Python (bpy) scene editor for SimEditor (live WebXR/Three.js viewer).
${screenshotSection}

Reply ONLY with a single valid JSON object with two string keys:
{
  "summary": "concise 1-line summary of the visual change (max 65 chars)",
  "python": "self-contained Blender 5.2 Python script using bpy/math/mathutils/sim_helpers (or empty string if the user only asked a question)"
}

USER COMMENT ON OBJECT:
- Target Blender Object Name: ${resolvedTargetName}
- Original Clicked Label: ${note.objectName}
- sim_id: ${note.simId ?? 'none'}
- sim_category: ${note.simCategory ?? 'none'}
- Clicked Point (Blender Z-up meters): ${JSON.stringify(blenderHit)}
- Surface Normal at Click (Blender Z-up): ${JSON.stringify(blenderNormal)}
${cameraLines}
- Spoken Instruction: "${note.text}"
${recentHistory}
CURRENT SCENE MANIFEST (JSON):
${focusedManifestJson}

PRE-IMPORTED HELPERS & BLENDER 5.2 RULES:
1. Pre-imported globals: \`bpy\`, \`math\`, \`mathutils\`, \`Vector\`, \`Euler\`, \`Matrix\`, plus \`sim_helpers\` functions:
   - \`find_obj(name, sim_id=None)\`: finds an object by exact name, \`sim_id\`, or space/underscore-normalized name. ALWAYS use \`find_obj("${resolvedTargetName}", ${JSON.stringify(note.simId ?? null)})\` instead of raw \`bpy.data.objects.get\`.
   - \`find_siblings(obj)\`: returns related mesh parts in the same parent/prefix group.
   - \`world_bbox(obj)\`: returns \`(min_vec, max_vec, center_vec, size_vec)\` in world coordinates.
   - \`move_world_delta(obj, delta_vec)\`: shifts an object in world space safely (even if parented).
   - \`place_on_z(obj, target_z)\`: rests an object's world-space bottom cleanly on \`target_z\`.
   - \`scale_keep_bottom(obj, sx, sy=None, sz=None)\`: scales while keeping the bottom anchored on its surface.
   - \`make_unique_material(obj, slot=0)\`: clones a shared material (\`users > 1\`) so unrelated objects are never recolored.
   - \`set_pbr(mat, base_color=..., roughness=..., metallic=..., emission_color=..., emission_strength=..., clear_links=True)\`: sets Principled BSDF values AND unlinks old texture/procedural nodes when \`clear_links=True\`.
   - \`create_material(name, base_color, roughness=0.5, metallic=0.0, emission_color=None, emission_strength=0.0)\`: creates a clean GLB-ready material.
2. Blender uses Z-up meters (X right, Y forward, Z up). Use the User Look/Right directions and Surface Normal above to interpret relative terms ("in front", "to the left", "facing me", "behind").
3. GLB / Three.js Export Compatibility (CRITICAL):
   - The scene is exported to GLB for Three.js WebXR right after your script runs.
   - Flat Principled BSDF inputs (Base Color, Roughness, Metallic, Emission) and Image Textures export cleanly.
   - Complex procedural Blender shader nodes (Noise, Voronoi, Checker, ColorRamp, MixRGB chains) DO NOT export to GLB and will look broken or unchanged in Three.js! To remove an image/grid pattern or set a clean material look, use \`set_pbr(mat, ..., clear_links=True)\`.
4. Always keep placed or scaled objects grounded cleanly (check nearby floor/surface Z via \`world_bbox\`) and avoid overlapping/clipping neighboring objects.
5. If you create any new object, give it a clear \`obj.name\`, assign \`obj["sim_id"]\` and \`obj["sim_category"]\`, and assign a clean Principled BSDF material.
6. If the user is purely asking a diagnostic question (e.g. "what is this?" or "where did X go?") rather than requesting a change, you may return \`"python": ""\` and answer concisely in \`"summary"\`.
7. Do NOT save the .blend file or export .glb — the host script saves and exports automatically.`;
}

function buildRepairPrompt(originalPrompt, failedPython, blenderError) {
  return `${originalPrompt}

PREVIOUS ATTEMPT FAILED IN BLENDER 5.2:
\`\`\`python
${failedPython}
\`\`\`

ERROR OUTPUT:
${blenderError.slice(-2000)}

Fix the Python script and reply ONLY with the corrected JSON object {"summary": "...", "python": "..."}. Do NOT edit files or run shell commands.`;
}

function buildVisualVerifyPrompt({
  note,
  appliedSummary,
  appliedPython,
  beforeViews,
  afterViews,
}) {
  return `You are visually verifying a 3D Blender scene edit for SimEditor.
First use your Read tool ONLY to inspect these BEFORE and AFTER screenshots. Do NOT read other files, edit files, or run shell commands.

BEFORE SCREENSHOTS (cyan sphere marks the clicked point):
${beforeViews.map((v) => `- BEFORE ${v.view.toUpperCase()}: ${v.path}`).join('\n')}

AFTER SCREENSHOTS:
${afterViews.map((v) => `- AFTER ${v.view.toUpperCase()}: ${v.path}`).join('\n')}

USER REQUEST ON "${note.blenderName || note.objectName}":
"${note.text}"

APPLIED SCRIPT (summary: "${appliedSummary}"):
\`\`\`python
${appliedPython}
\`\`\`

Compare BEFORE vs AFTER carefully:
- Did the requested change visibly happen and match the user's intent?
- Is anything floating, sinking through the floor, clipping into a wall/machine, placed on the wrong side, or facing the wrong direction?
- If the user asked for a color/material/texture change, did it actually change visually?

Reply ONLY with a single valid JSON object:
- If the result looks good and accurate:
  {"ok": true, "summary": "${appliedSummary}"}
- If there is a clear visual defect you can fix cleanly in a revised script (which will run on the original BEFORE scene):
  {"ok": false, "issue": "short description of what looked wrong", "summary": "concise 1-line summary (max 65 chars)", "python": "complete corrected Blender 5.2 Python script using bpy/math/mathutils/sim_helpers"}`;
}

/**
 * Snapshots scenes/active.blend, renders preview views, asks Astra via amp CLI
 * for a bpy patch, applies it in headless Blender (with 1 error retry + optional
 * visual verification pass), and re-exports public/scenes/active.glb + manifest.
 */
export function applyNoteWithAstra(note, logger) {
  return serializeOp(async () => {
    const startedAt = Date.now();
    await ensureActiveSceneAndManifest();
    fs.mkdirSync(HISTORY_DIR, { recursive: true });

    const revisionId = `rev-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
    const snapshotPath = path.join(HISTORY_DIR, `${revisionId}.blend`);
    const patchPath = path.join(HISTORY_DIR, `${revisionId}.py`);

    // Always snapshot the current active.blend before touching anything
    fs.copyFileSync(ACTIVE_BLEND, snapshotPath);

    const blenderHit = threeToBlenderVec(note.worldPosition) || [0, 0, 0];
    const blenderNormal = threeToBlenderVec(note.surfaceNormal) || [0, 0, 1];
    const blenderCamPos = threeToBlenderVec(note.cameraPosition);
    const blenderCamFwd = threeToBlenderVec(note.cameraForward);
    const blenderCamRight = threeToBlenderVec(note.cameraRight);

    const manifestJson = fs.readFileSync(MANIFEST_PATH, 'utf8');
    const targetNameHint = note.blenderName || note.objectName;

    const beforeViews = await renderPreviewViews({
      blendPath: ACTIVE_BLEND,
      prefix: `${revisionId}-before`,
      blenderHit,
      blenderNormal,
      blenderCamPos,
      blenderCamFwd,
      targetName: targetNameHint,
      simId: note.simId,
      markHit: true,
      logger,
    });

    const prompt = buildEditPrompt({
      note,
      manifestJson,
      blenderHit,
      blenderNormal,
      blenderCamPos,
      blenderCamFwd,
      blenderCamRight,
      beforeViews,
    });

    logger?.info?.(
      `[SimEditor] Sending #${note.number} ${targetNameHint} ("${note.text}") to Astra (${DEFAULT_AMP_MODEL}, effort=${DEFAULT_AMP_EFFORT}, views=${beforeViews.length})…`
    );

    const rawResponse = await invokeAmp(prompt);
    let parsed = parseModelPatchResponse(rawResponse);
    fs.writeFileSync(patchPath, (parsed.python || '# no-op\n') + '\n', 'utf8');

    const applyPatchWithRetry = async () => {
      if (!parsed.python) return;
      try {
        await runBlenderScript(APPLY_SCRIPT, [patchPath, ACTIVE_BLEND, ACTIVE_GLB]);
      } catch (firstErr) {
        const errMsg = `${firstErr.stderr || ''}\n${firstErr.message || ''}`.trim();
        logger?.warn?.(`[SimEditor] Blender patch failed on attempt 1, requesting Astra repair…`);
        fs.copyFileSync(snapshotPath, ACTIVE_BLEND);

        const repairPrompt = buildRepairPrompt(prompt, parsed.python, errMsg);
        const repairRaw = await invokeAmp(repairPrompt);
        parsed = parseModelPatchResponse(repairRaw);
        fs.writeFileSync(patchPath, (parsed.python || '# no-op\n') + '\n', 'utf8');

        if (!parsed.python) return;
        try {
          await runBlenderScript(APPLY_SCRIPT, [patchPath, ACTIVE_BLEND, ACTIVE_GLB]);
        } catch (secondErr) {
          fs.copyFileSync(snapshotPath, ACTIVE_BLEND);
          const finalMsg = (secondErr.stderr || secondErr.message || 'Blender patch failed').trim();
          throw new Error(finalMsg.split('\n').slice(-4).join(' | '));
        }
      }
    };

    await applyPatchWithRetry();

    // Optional visual verification pass: render AFTER views and let Astra self-correct once if needed
    let visualVerified = false;
    let visualRefined = false;
    if (parsed.python && ENABLE_VISUAL_VERIFY && beforeViews.length > 0) {
      const afterViews = await renderPreviewViews({
        blendPath: ACTIVE_BLEND,
        prefix: `${revisionId}-after`,
        blenderHit,
        blenderNormal,
        blenderCamPos,
        blenderCamFwd,
        targetName: targetNameHint,
        simId: note.simId,
        markHit: false,
        logger,
      });

      if (afterViews.length > 0) {
        try {
          logger?.info?.(`[SimEditor] Running visual verification for #${note.number}…`);
          const verifyPrompt = buildVisualVerifyPrompt({
            note,
            appliedSummary: parsed.summary,
            appliedPython: parsed.python,
            beforeViews,
            afterViews,
          });
          const verifyRaw = await invokeAmp(verifyPrompt);
          const verdict = parseVisualVerifyResponse(verifyRaw);

          if (verdict?.ok === true) {
            visualVerified = true;
            if (verdict.summary) parsed.summary = verdict.summary;
          } else if (verdict && verdict.ok === false && verdict.python) {
            logger?.info?.(
              `[SimEditor] Visual check flagged issue ("${verdict.issue}"), applying refined patch…`
            );
            const firstGoodBlend = path.join(HISTORY_DIR, `${revisionId}.firstgood.blend`);
            fs.copyFileSync(ACTIVE_BLEND, firstGoodBlend);
            try {
              fs.copyFileSync(snapshotPath, ACTIVE_BLEND);
              fs.writeFileSync(patchPath, verdict.python + '\n', 'utf8');
              await runBlenderScript(APPLY_SCRIPT, [patchPath, ACTIVE_BLEND, ACTIVE_GLB]);
              parsed = {
                summary: verdict.summary || parsed.summary,
                python: verdict.python,
              };
              visualVerified = true;
              visualRefined = true;
            } catch (refineErr) {
              logger?.warn?.(
                `[SimEditor] Visual refinement patch failed, keeping initial edit: ${(refineErr?.message || '').split('\n')[0]}`
              );
              fs.copyFileSync(firstGoodBlend, ACTIVE_BLEND);
              fs.writeFileSync(patchPath, parsed.python + '\n', 'utf8');
              await runBlenderScript(EXPORT_SCRIPT, [ACTIVE_BLEND, ACTIVE_GLB, '--no-copy-active']);
            } finally {
              if (fs.existsSync(firstGoodBlend)) fs.unlinkSync(firstGoodBlend);
            }
          }
        } catch (verifyErr) {
          logger?.warn?.(
            `[SimEditor] Visual verification skipped: ${(verifyErr?.message || '').split('\n')[0]}`
          );
        }
      }
    }

    const durationMs = Date.now() - startedAt;
    const revision = {
      revisionId,
      noteId: note.id,
      noteNumber: note.number,
      objectName: targetNameHint,
      simId: note.simId,
      promptText: note.text,
      summary: parsed.summary,
      snapshotPath: toPortableRepoPath(snapshotPath),
      patchPath: toPortableRepoPath(patchPath),
      visualVerified,
      visualRefined,
      durationMs,
      createdAt: new Date().toISOString(),
      undone: false,
    };

    const revisions = readRevisions();
    revisions.push(revision);
    writeRevisions(revisions);

    logger?.info?.(
      `[SimEditor] Astra applied #${note.number} (${durationMs}ms${visualRefined ? ', visually refined' : visualVerified ? ', visually verified' : ''}): ${parsed.summary}`
    );

    return revision;
  });
}

/**
 * Restores the pre-edit .blend snapshot for a given revisionId (or the most recent
 * un-undone revision if revisionId is omitted) and re-exports active.glb + manifest.
 */
export function undoSceneRevision(revisionId, logger) {
  return serializeOp(async () => {
    const revisions = readRevisions();
    let targetIndex = -1;

    if (revisionId) {
      targetIndex = revisions.findIndex((r) => r.revisionId === revisionId && !r.undone);
    } else {
      for (let i = revisions.length - 1; i >= 0; i -= 1) {
        if (!revisions[i].undone) {
          targetIndex = i;
          break;
        }
      }
    }

    if (targetIndex === -1) {
      throw new Error('No scene change available to undo.');
    }

    const target = revisions[targetIndex];
    const resolvedSnapshotPath = resolveHistoryFile(target.snapshotPath);
    if (!resolvedSnapshotPath) {
      throw new Error(`Snapshot file missing for revision ${target.revisionId}`);
    }

    fs.copyFileSync(resolvedSnapshotPath, ACTIVE_BLEND);
    await runBlenderScript(EXPORT_SCRIPT, [ACTIVE_BLEND, ACTIVE_GLB, '--no-copy-active']);

    // Mark this revision (and any later revisions built on top of it) as undone
    const undoneNoteIds = new Set();
    for (let i = targetIndex; i < revisions.length; i += 1) {
      if (!revisions[i].undone) {
        revisions[i].undone = true;
        revisions[i].undoneAt = new Date().toISOString();
        undoneNoteIds.add(revisions[i].noteId);
      }
    }
    writeRevisions(revisions);

    logger?.info?.(`[SimEditor] Undid revision ${target.revisionId} (${target.summary})`);
    return {
      revision: target,
      undoneNoteIds: [...undoneNoteIds],
    };
  });
}
