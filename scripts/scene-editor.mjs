import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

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

const DEFAULT_AMP_MODEL = process.env.SIMEDITOR_AMP_MODEL || 'openai/gpt-6-astra';
const DEFAULT_AMP_EFFORT = process.env.SIMEDITOR_AMP_EFFORT || 'low';

let operationChain = Promise.resolve();

function serializeOp(fn) {
  const next = operationChain.then(fn, fn);
  operationChain = next.catch(() => {});
  return next;
}

export function findAmpBinary() {
  const candidates = [
    process.env.AMP_BIN,
    path.join(os.homedir(), '.local', 'bin', 'amp'),
    '/opt/homebrew/bin/amp',
    '/usr/local/bin/amp',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function findBlenderBinary() {
  const candidates = [
    process.env.BLENDER_BIN,
    '/Applications/Blender.app/Contents/MacOS/Blender',
    '/opt/homebrew/bin/blender',
    '/usr/local/bin/blender',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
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

function parseModelPatchResponse(rawText) {
  const trimmed = rawText.trim();

  const tryParseJson = (str) => {
    try {
      const obj = JSON.parse(str);
      if (obj && typeof obj.python === 'string' && obj.python.trim()) {
        return {
          summary:
            typeof obj.summary === 'string' && obj.summary.trim()
              ? obj.summary.trim()
              : 'Updated 3D scene',
          python: obj.python.trim(),
        };
      }
    } catch {
      // fall through
    }
    return null;
  };

  // 1. Direct JSON
  const direct = tryParseJson(trimmed);
  if (direct) return direct;

  // 2. Fenced ```json ... ``` block
  const jsonFence = trimmed.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
  if (jsonFence) {
    const parsed = tryParseJson(jsonFence[1].trim());
    if (parsed) return parsed;
  }

  // 3. First outermost JSON object
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const parsed = tryParseJson(trimmed.slice(firstBrace, lastBrace + 1));
    if (parsed) return parsed;
  }

  // 4. Fallback fenced ```python ... ``` block
  const pyFence = trimmed.match(/```python\s*\n([\s\S]*?)```/i);
  if (pyFence && pyFence[1].trim()) {
    return {
      summary: 'Applied Blender Python edit',
      python: pyFence[1].trim(),
    };
  }

  throw new Error(`Could not parse Blender Python patch from Astra response: ${trimmed.slice(0, 300)}`);
}

function buildFocusedManifestJson(rawManifestJson, note, blenderHit) {
  let manifest;
  try {
    manifest = JSON.parse(rawManifestJson);
  } catch {
    return rawManifestJson;
  }

  const objects = Array.isArray(manifest.objects) ? manifest.objects : [];
  if (objects.length <= 45) {
    return rawManifestJson;
  }

  // For large industrial scenes (e.g. 500+ meshes), give Astra full detail on:
  // 1) the exact target object, 2) sibling parts sharing the same prefix/group,
  // 3) the 28 nearest neighboring meshes by 3D distance to the clicked point.
  const targetPrefix = note.objectName.split(/[|_]/)[0].trim().toLowerCase();
  const [hx, hy, hz] = blenderHit;

  const distSq = (obj) => {
    const loc = obj.world_bbox_min && obj.world_bbox_max
      ? [
          (obj.world_bbox_min[0] + obj.world_bbox_max[0]) / 2,
          (obj.world_bbox_min[1] + obj.world_bbox_max[1]) / 2,
          (obj.world_bbox_min[2] + obj.world_bbox_max[2]) / 2,
        ]
      : obj.blender_location || [0, 0, 0];
    return (loc[0] - hx) ** 2 + (loc[1] - hy) ** 2 + (loc[2] - hz) ** 2;
  };

  const selected = new Map();
  for (const obj of objects) {
    const isExact =
      obj.name === note.objectName || (note.simId && obj.sim_id === note.simId);
    const isSibling =
      targetPrefix.length >= 3 && obj.name.toLowerCase().startsWith(targetPrefix);
    if (isExact || isSibling) {
      selected.set(obj.name, obj);
    }
  }

  const nearest = [...objects]
    .sort((a, b) => distSq(a) - distSq(b))
    .slice(0, 28);
  for (const obj of nearest) {
    selected.set(obj.name, obj);
  }

  const focused = {
    coordinate_system: manifest.coordinate_system,
    total_scene_objects: objects.length,
    note: 'Showing target object, sibling parts with matching prefix, and nearest neighbors. All other objects remain in bpy.data.objects.',
    objects: [...selected.values()].slice(0, 65),
  };
  return JSON.stringify(focused, null, 2);
}

function buildEditPrompt(note, manifestJson) {
  const [tx, ty, tz] = note.worldPosition || [0, 0, 0];
  const blenderHit = [
    Number(tx.toFixed(4)),
    Number((-tz).toFixed(4)),
    Number(ty.toFixed(4)),
  ];
  const focusedManifest = buildFocusedManifestJson(manifestJson, note, blenderHit);

  return `You are a Blender 5.2 Python (bpy) scene editor for SimEditor.
IMPORTANT: Do NOT use any tools, do NOT inspect or modify any files, and do NOT run shell commands.
Reply ONLY with a single valid JSON object with two string keys:
{
  "summary": "concise 1-line summary of the visual change (max 65 chars)",
  "python": "self-contained Blender 5.2 Python script using bpy/math/mathutils"
}

USER COMMENT ON OBJECT:
- Object Name: ${note.objectName}
- sim_id: ${note.simId ?? 'none'}
- sim_category: ${note.simCategory ?? 'none'}
- Clicked Point (Blender Z-up meters): ${JSON.stringify(blenderHit)}
- Spoken Instruction: "${note.text}"

CURRENT SCENE MANIFEST (JSON):
${focusedManifest}

BLENDER 5.2 EDITING RULES:
1. \`bpy\`, \`math\`, \`mathutils\`, \`Vector\`, \`Euler\`, and \`Matrix\` are pre-imported.
2. Blender uses Z-up meters (X right, Y forward, Z up).
3. Find the target object by exact name \`bpy.data.objects.get("${note.objectName}")\` (or by matching \`obj.get("sim_id") == "${note.simId ?? ''}"\`). If the user refers to a multi-part furniture group (like Accent_Chair_* or Workbench_* or Floor_Lamp_* or Bookshelf_*), update all relevant sibling parts coherently if the instruction applies to the whole piece.
4. When scaling an object that sits on the floor or a surface (e.g., making a vase taller or wider), compute its pre-scale minimum world Z (\`min_z\`), apply the scale, update the view layer (\`bpy.context.view_layer.update()\`), compute its new minimum world Z, and shift \`obj.location.z += old_min_z - new_min_z\` so it stays resting cleanly on its surface without sinking or floating!
5. When editing a material's color/roughness/metallic/emission, ALWAYS copy the material first if \`mat.users > 1\` (\`mat = mat.copy(); obj.data.materials[0] = mat\`) so you never accidentally recolor unrelated objects.
6. In Blender 5.2, set Principled BSDF inputs with 4-tuple RGBA linear values (e.g., dark navy blue is \`(0.03, 0.08, 0.28, 1.0)\`). Only access \`mat.node_tree.nodes.get("Principled BSDF")\`; do NOT touch \`mat.use_nodes\` if \`mat.node_tree\` already exists.
7. If you create any new object, give it a clear \`obj.name\`, assign \`obj["sim_id"]\` and \`obj["sim_category"]\`, and assign a Principled BSDF material.
8. Do NOT save the .blend file or export .glb — the host script saves and exports automatically after your code executes.`;
}

function buildRepairPrompt(originalPrompt, failedPython, blenderError) {
  return `${originalPrompt}

PREVIOUS ATTEMPT FAILED IN BLENDER 5.2:
\`\`\`python
${failedPython}
\`\`\`

ERROR OUTPUT:
${blenderError.slice(-2000)}

Fix the Python script and reply ONLY with the corrected JSON object {"summary": "...", "python": "..."}. Do NOT use any tools.`;
}

/**
 * Snapshots scenes/active.blend, asks Astra via amp CLI for a bpy patch,
 * applies it in headless Blender (with 1 automatic retry on Python error),
 * and re-exports public/scenes/active.glb + scenes/scene_manifest.json.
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

    const manifestJson = fs.readFileSync(MANIFEST_PATH, 'utf8');
    const prompt = buildEditPrompt(note, manifestJson);

    logger?.info?.(
      `[SimEditor] Sending #${note.number} ${note.objectName} ("${note.text}") to Astra (${DEFAULT_AMP_MODEL})…`
    );

    const rawResponse = await invokeAmp(prompt);
    let parsed = parseModelPatchResponse(rawResponse);
    fs.writeFileSync(patchPath, parsed.python + '\n', 'utf8');

    try {
      await runBlenderScript(APPLY_SCRIPT, [patchPath, ACTIVE_BLEND, ACTIVE_GLB]);
    } catch (firstErr) {
      const errMsg = `${firstErr.stderr || ''}\n${firstErr.message || ''}`.trim();
      logger?.warn?.(`[SimEditor] Blender patch failed on attempt 1, requesting Astra repair…`);
      // Restore snapshot before retry just in case
      fs.copyFileSync(snapshotPath, ACTIVE_BLEND);

      const repairPrompt = buildRepairPrompt(prompt, parsed.python, errMsg);
      const repairRaw = await invokeAmp(repairPrompt);
      parsed = parseModelPatchResponse(repairRaw);
      fs.writeFileSync(patchPath, parsed.python + '\n', 'utf8');

      try {
        await runBlenderScript(APPLY_SCRIPT, [patchPath, ACTIVE_BLEND, ACTIVE_GLB]);
      } catch (secondErr) {
        fs.copyFileSync(snapshotPath, ACTIVE_BLEND);
        const finalMsg = (secondErr.stderr || secondErr.message || 'Blender patch failed').trim();
        throw new Error(finalMsg.split('\n').slice(-4).join(' | '));
      }
    }

    const durationMs = Date.now() - startedAt;
    const revision = {
      revisionId,
      noteId: note.id,
      noteNumber: note.number,
      objectName: note.objectName,
      simId: note.simId,
      promptText: note.text,
      summary: parsed.summary,
      snapshotPath,
      patchPath,
      durationMs,
      createdAt: new Date().toISOString(),
      undone: false,
    };

    const revisions = readRevisions();
    revisions.push(revision);
    writeRevisions(revisions);

    logger?.info?.(
      `[SimEditor] Astra applied #${note.number} (${durationMs}ms): ${parsed.summary}`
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
    if (!fs.existsSync(target.snapshotPath)) {
      throw new Error(`Snapshot file missing for revision ${target.revisionId}`);
    }

    fs.copyFileSync(target.snapshotPath, ACTIVE_BLEND);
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
