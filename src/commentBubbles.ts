import * as THREE from 'three';
import type { CreateNoteInput, NoteSource, SceneNote } from './types';

export type BubbleVisualState =
  | 'normal'
  | 'listening'
  | 'transcribing'
  | 'applying'
  | 'applied'
  | 'error';

export type BubbleActionType = 'apply' | 'resolve' | 'undo' | 'dismiss';

export interface BubbleActionTarget {
  noteId: string;
  action: BubbleActionType;
}

interface PillMeshEntry {
  mesh: THREE.Mesh;
  action: BubbleActionType;
  normalTex: THREE.CanvasTexture;
  hoverTex: THREE.CanvasTexture;
}

interface BubbleEntry {
  note: SceneNote;
  overrideState: 'listening' | 'transcribing' | null;
  renderedState: BubbleVisualState;
  group: THREE.Group;
  stem: THREE.Line;
  sprite: THREE.Sprite;
  texture: THREE.CanvasTexture;
  actionBar: THREE.Group;
  pills: PillMeshEntry[];
  spawnProgress: number;
  baseSpriteScale: THREE.Vector3;
}

const SOURCE_LABELS: Record<NoteSource, string> = {
  'hand-pinch': 'Pinch',
  'controller-trigger': 'Trigger',
  gaze: 'Gaze',
  'desktop-click': 'Click',
};

export function formatObjectName(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];

  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i += 1) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length === maxLines - 1) {
        const rest = words.slice(i).join(' ');
        let clipped = rest;
        while (clipped.length > 3 && ctx.measureText(`${clipped}…`).width > maxWidth) {
          clipped = clipped.slice(0, -1);
        }
        lines.push(clipped === rest ? clipped : `${clipped}…`);
        return lines;
      }
    }
  }
  lines.push(current);
  return lines.slice(0, maxLines);
}

function createPillTexture(
  label: string,
  bgColor: string,
  borderColor: string,
  textColor = '#ffffff'
): THREE.CanvasTexture {
  const width = 300;
  const height = 96;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, width, height);

  drawRoundedRect(ctx, 8, 8, width - 16, height - 16, 28);
  ctx.fillStyle = bgColor;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = borderColor;
  ctx.stroke();

  ctx.font = '700 32px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, width / 2, height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function createBubbleTexture(
  note: SceneNote,
  visualState: BubbleVisualState
): THREE.CanvasTexture {
  const width = 700;
  const height = 310;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, width, height);

  const pad = 18;
  const cardX = pad;
  const cardY = pad;
  const cardW = width - pad * 2;
  const cardH = height - pad * 2 - 28;
  const radius = 26;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;

  ctx.beginPath();
  ctx.moveTo(cardX + radius, cardY);
  ctx.lineTo(cardX + cardW - radius, cardY);
  ctx.quadraticCurveTo(cardX + cardW, cardY, cardX + cardW, cardY + radius);
  ctx.lineTo(cardX + cardW, cardY + cardH - radius);
  ctx.quadraticCurveTo(cardX + cardW, cardY + cardH, cardX + cardW - radius, cardY + cardH);
  ctx.lineTo(width / 2 + 20, cardY + cardH);
  ctx.lineTo(width / 2, cardY + cardH + 26);
  ctx.lineTo(width / 2 - 20, cardY + cardH);
  ctx.lineTo(cardX + radius, cardY + cardH);
  ctx.quadraticCurveTo(cardX, cardY + cardH, cardX, cardY + cardH - radius);
  ctx.lineTo(cardX, cardY + radius);
  ctx.quadraticCurveTo(cardX, cardY, cardX + radius, cardY);
  ctx.closePath();

  const grad = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
  switch (visualState) {
    case 'listening':
      grad.addColorStop(0, 'rgba(46, 20, 29, 0.97)');
      grad.addColorStop(1, 'rgba(26, 13, 20, 0.97)');
      break;
    case 'transcribing':
      grad.addColorStop(0, 'rgba(43, 32, 17, 0.97)');
      grad.addColorStop(1, 'rgba(24, 19, 12, 0.97)');
      break;
    case 'applying':
      grad.addColorStop(0, 'rgba(34, 22, 54, 0.97)');
      grad.addColorStop(1, 'rgba(19, 14, 34, 0.97)');
      break;
    case 'applied':
      grad.addColorStop(0, 'rgba(16, 40, 33, 0.97)');
      grad.addColorStop(1, 'rgba(11, 25, 22, 0.97)');
      break;
    case 'error':
      grad.addColorStop(0, 'rgba(52, 20, 22, 0.97)');
      grad.addColorStop(1, 'rgba(28, 12, 14, 0.97)');
      break;
    default:
      grad.addColorStop(0, 'rgba(20, 29, 45, 0.96)');
      grad.addColorStop(1, 'rgba(13, 19, 31, 0.96)');
      break;
  }
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  const borderColors: Record<BubbleVisualState, string> = {
    listening: 'rgba(255, 96, 112, 0.96)',
    transcribing: 'rgba(255, 185, 74, 0.95)',
    applying: 'rgba(168, 130, 255, 0.96)',
    applied: 'rgba(52, 211, 153, 0.95)',
    error: 'rgba(255, 107, 107, 0.96)',
    normal: 'rgba(98, 182, 255, 0.92)',
  };
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = borderColors[visualState];
  ctx.stroke();

  const badgeText =
    visualState === 'listening'
      ? 'REC'
      : visualState === 'applying'
        ? 'AI'
        : visualState === 'applied'
          ? '✓'
          : visualState === 'error'
            ? '!'
            : `#${note.number}`;

  const badgeColors: Record<BubbleVisualState, string> = {
    listening: '#e84355',
    transcribing: '#d98a1c',
    applying: '#7c5cff',
    applied: '#10b981',
    error: '#dc2626',
    normal: '#3884ff',
  };

  ctx.font = '700 26px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const badgeWidth = Math.max(62, ctx.measureText(badgeText).width + 28);
  const badgeX = cardX + 24;
  const badgeY = cardY + 24;
  const badgeH = 44;

  drawRoundedRect(ctx, badgeX, badgeY, badgeWidth, badgeH, 14);
  ctx.fillStyle = badgeColors[visualState];
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(badgeText, badgeX + badgeWidth / 2, badgeY + badgeH / 2 + 1);

  const sourceLabel =
    visualState === 'listening'
      ? 'Mic On'
      : visualState === 'transcribing'
        ? 'Whisper'
        : visualState === 'applying'
          ? 'Astra'
          : visualState === 'applied'
            ? 'Applied'
            : visualState === 'error'
              ? 'Error'
              : (SOURCE_LABELS[note.source] ?? note.source);

  ctx.font = '600 21px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const sourceWidth = ctx.measureText(sourceLabel).width + 24;
  const sourceX = cardX + cardW - sourceWidth - 22;
  const sourceY = cardY + 28;
  drawRoundedRect(ctx, sourceX, sourceY, sourceWidth, 34, 12);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
  ctx.fill();
  ctx.fillStyle =
    visualState === 'applied'
      ? '#a7f3d0'
      : visualState === 'applying'
        ? '#ddd6fe'
        : visualState === 'listening' || visualState === 'error'
          ? '#ffb3bc'
          : visualState === 'transcribing'
            ? '#ffd996'
            : '#b9d4ff';
  ctx.textAlign = 'center';
  ctx.fillText(sourceLabel, sourceX + sourceWidth / 2, sourceY + 17);

  // Object name header
  const titleX = badgeX + badgeWidth + 16;
  const maxTitleWidth = sourceX - titleX - 16;
  ctx.font = '700 32px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillStyle = '#f5f8ff';
  ctx.textAlign = 'left';
  let title = formatObjectName(note.objectName);
  while (title.length > 3 && ctx.measureText(title).width > maxTitleWidth) {
    title = `${title.slice(0, -2)}…`;
  }
  ctx.fillText(title, titleX, badgeY + badgeH / 2 + 1);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cardX + 24, cardY + 84);
  ctx.lineTo(cardX + cardW - 24, cardY + 84);
  ctx.stroke();

  let bodyText = note.text;
  if (visualState === 'listening') {
    bodyText = 'Listening… speak your note (pause or pinch again to finish)';
  } else if (visualState === 'transcribing') {
    bodyText = 'Transcribing locally with Whisper…';
  } else if (visualState === 'applying') {
    bodyText = `Astra is editing: "${note.text}"`;
  } else if (visualState === 'applied') {
    bodyText = note.lastSummary ? `${note.lastSummary}` : note.text;
  } else if (visualState === 'error') {
    bodyText = note.lastError ? `Edit failed: ${note.lastError}` : 'Edit failed — tap Retry';
  }

  ctx.font = '500 27px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillStyle =
    visualState === 'listening' || visualState === 'error'
      ? '#ffd7dc'
      : visualState === 'transcribing'
        ? '#ffe7be'
        : visualState === 'applying'
          ? '#e9ddff'
          : visualState === 'applied'
            ? '#d1fae5'
            : '#d7e4f8';
  ctx.textBaseline = 'top';
  const lines = wrapText(ctx, bodyText, cardW - 48, 3);
  lines.forEach((line, idx) => {
    ctx.fillText(line, cardX + 24, cardY + 102 + idx * 38);
  });

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function resolveVisualState(
  note: SceneNote,
  overrideState: 'listening' | 'transcribing' | null
): BubbleVisualState {
  if (overrideState) return overrideState;
  if (note.status === 'applying') return 'applying';
  if (note.status === 'applied') return 'applied';
  if (note.status === 'error') return 'error';
  return 'normal';
}

export class CommentBubbleManager {
  readonly group = new THREE.Group();

  private readonly entries = new Map<string, BubbleEntry>();
  private readonly listeners = new Set<(notes: SceneNote[]) => void>();
  private readonly dotGeometry = new THREE.SphereGeometry(0.018, 16, 16);
  private readonly pillGeometry = new THREE.PlaneGeometry(0.24, 0.076);
  private readonly dotMaterial = new THREE.MeshStandardMaterial({
    color: 0x5bb3ff,
    emissive: 0x2477ff,
    emissiveIntensity: 0.9,
    roughness: 0.25,
  });
  private readonly stemMaterial = new THREE.LineBasicMaterial({
    color: 0x7bc2ff,
    transparent: true,
    opacity: 0.9,
  });

  private notes: SceneNote[] = [];
  private hoveredPillMesh: THREE.Mesh | null = null;
  private pulseClock = 0;

  constructor(parentScene: THREE.Scene) {
    this.group.name = 'SimEditor_CommentBubbles';
    parentScene.add(this.group);
  }

  get allNotes(): SceneNote[] {
    return this.notes;
  }

  onChange(listener: (notes: SceneNote[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.notes);
    return () => this.listeners.delete(listener);
  }

  getActionPillMeshes(): THREE.Mesh[] {
    const meshes: THREE.Mesh[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.actionBar.visible) continue;
      for (const pill of entry.pills) {
        meshes.push(pill.mesh);
      }
    }
    return meshes;
  }

  getActionForMesh(mesh: THREE.Object3D): BubbleActionTarget | null {
    const data = mesh.userData as { simeditorAction?: BubbleActionType; noteId?: string };
    if (data?.simeditorAction && data?.noteId) {
      return { action: data.simeditorAction, noteId: data.noteId };
    }
    return null;
  }

  setHoveredPill(mesh: THREE.Mesh | null): void {
    if (this.hoveredPillMesh === mesh) return;

    if (this.hoveredPillMesh) {
      this.applyPillHoverVisual(this.hoveredPillMesh, false);
    }
    this.hoveredPillMesh = mesh;
    if (this.hoveredPillMesh) {
      this.applyPillHoverVisual(this.hoveredPillMesh, true);
    }
  }

  private applyPillHoverVisual(mesh: THREE.Mesh, hovered: boolean): void {
    for (const entry of this.entries.values()) {
      const pill = entry.pills.find((p) => p.mesh === mesh);
      if (!pill) continue;
      const mat = pill.mesh.material as THREE.MeshBasicMaterial;
      mat.map = hovered ? pill.hoverTex : pill.normalTex;
      mat.needsUpdate = true;
      pill.mesh.scale.setScalar(hovered ? 1.1 : 1.0);
      return;
    }
  }

  setBubbleVisualState(noteId: string, state: 'normal' | 'listening' | 'transcribing'): void {
    const entry = this.entries.get(noteId);
    if (!entry) return;
    entry.overrideState = state === 'normal' ? null : state;
    this.updateEntryVisuals(entry);
  }

  /**
   * After a Blender edit hot-reloads active.glb, re-anchors existing comment bubbles
   * onto their moved/resized objects using sim_id / objectName + localPosition.
   */
  reanchorToScene(sceneRoot: THREE.Object3D): void {
    const bySimId = new Map<string, THREE.Object3D>();
    const byName = new Map<string, THREE.Object3D>();
    sceneRoot.updateMatrixWorld(true);

    sceneRoot.traverse((obj) => {
      if (obj.userData && typeof obj.userData.sim_id === 'string') {
        bySimId.set(obj.userData.sim_id, obj);
      }
      if (obj.name) {
        byName.set(obj.name, obj);
      }
    });

    const box = new THREE.Box3();
    const center = new THREE.Vector3();

    for (const entry of this.entries.values()) {
      const target =
        (entry.note.simId ? bySimId.get(entry.note.simId) : undefined) ??
        byName.get(entry.note.objectName);
      if (!target) continue;

      box.setFromObject(target);
      if (box.isEmpty()) continue;

      box.getCenter(center);
      // Anchor smoothly near the top-center of the updated object so scaling/moving never buries the bubble
      const anchorPos = new THREE.Vector3(center.x, box.max.y, center.z);
      const normal = new THREE.Vector3(0, 1, 0);
      this.positionBubbleAt(entry, anchorPos, normal);
    }
  }

  async loadFromServer(): Promise<void> {
    try {
      const res = await fetch('/api/notes');
      if (!res.ok) return;
      const data = (await res.json()) as { notes?: SceneNote[] };
      if (Array.isArray(data.notes)) {
        this.syncNotes(data.notes);
      }
    } catch (err) {
      console.warn('[SimEditor] Could not load notes:', err);
    }
  }

  async createNote(input: CreateNoteInput): Promise<SceneNote | null> {
    try {
      const res = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { note: SceneNote; notes: SceneNote[] };
      if (Array.isArray(data.notes)) {
        this.syncNotes(data.notes);
      }
      return data.note;
    } catch (err) {
      console.error('[SimEditor] Failed to create note:', err);
      return null;
    }
  }

  async updateNoteText(id: string, text: string): Promise<SceneNote | null> {
    try {
      const res = await fetch(`/api/notes/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { note?: SceneNote; notes?: SceneNote[] };
      if (Array.isArray(data.notes)) {
        this.syncNotes(data.notes);
      }
      return data.note ?? null;
    } catch (err) {
      console.error('[SimEditor] Failed to update note:', err);
      return null;
    }
  }

  async applyNote(id: string): Promise<{ ok: boolean; summary?: string; error?: string }> {
    try {
      const res = await fetch(`/api/notes/${encodeURIComponent(id)}/apply`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as {
        notes?: SceneNote[];
        revision?: { summary?: string };
        error?: string;
      };
      if (Array.isArray(data.notes)) {
        this.syncNotes(data.notes);
      }
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true, summary: data.revision?.summary };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  async resolveNote(id: string): Promise<boolean> {
    try {
      const res = await fetch(`/api/notes/${encodeURIComponent(id)}/resolve`, {
        method: 'POST',
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { notes?: SceneNote[] };
      if (Array.isArray(data.notes)) {
        this.syncNotes(data.notes);
      }
      return true;
    } catch (err) {
      console.error('[SimEditor] Failed to resolve note:', err);
      return false;
    }
  }

  async undoNote(id: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch(`/api/notes/${encodeURIComponent(id)}/undo`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as {
        notes?: SceneNote[];
        error?: string;
      };
      if (Array.isArray(data.notes)) {
        this.syncNotes(data.notes);
      }
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  async undoLastSceneChange(): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch('/api/scene/undo', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as {
        notes?: SceneNote[];
        error?: string;
      };
      if (Array.isArray(data.notes)) {
        this.syncNotes(data.notes);
      }
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  async deleteNote(id: string): Promise<void> {
    try {
      const res = await fetch(`/api/notes/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) return;
      const data = (await res.json()) as { notes?: SceneNote[] };
      if (Array.isArray(data.notes)) {
        this.syncNotes(data.notes);
      }
    } catch (err) {
      console.error('[SimEditor] Failed to delete note:', err);
    }
  }

  async undoLastNote(): Promise<boolean> {
    if (this.notes.length === 0) return false;
    const last = this.notes[this.notes.length - 1];
    if (last.status === 'applied' && last.lastRevisionId) {
      const result = await this.undoNote(last.id);
      return result.ok;
    }
    await this.deleteNote(last.id);
    return true;
  }

  async clearAll(): Promise<void> {
    try {
      const res = await fetch('/api/notes', { method: 'DELETE' });
      if (!res.ok) return;
      this.syncNotes([]);
    } catch (err) {
      console.error('[SimEditor] Failed to clear notes:', err);
    }
  }

  syncNotes(nextNotes: SceneNote[]): void {
    this.notes = nextNotes;
    const incomingIds = new Set(nextNotes.map((n) => n.id));

    for (const [id, entry] of this.entries) {
      if (!incomingIds.has(id)) {
        if (this.hoveredPillMesh && entry.pills.some((p) => p.mesh === this.hoveredPillMesh)) {
          this.hoveredPillMesh = null;
        }
        this.disposeEntry(entry);
        this.entries.delete(id);
      }
    }

    for (const note of nextNotes) {
      const existing = this.entries.get(note.id);
      if (!existing) {
        const entry = this.buildBubbleEntry(note);
        this.entries.set(note.id, entry);
        this.group.add(entry.group);
      } else {
        const contentChanged =
          existing.note.text !== note.text ||
          existing.note.objectName !== note.objectName ||
          existing.note.source !== note.source ||
          existing.note.status !== note.status ||
          existing.note.lastSummary !== note.lastSummary ||
          existing.note.lastError !== note.lastError;
        const posChanged =
          existing.note.worldPosition[0] !== note.worldPosition[0] ||
          existing.note.worldPosition[1] !== note.worldPosition[1] ||
          existing.note.worldPosition[2] !== note.worldPosition[2] ||
          existing.note.surfaceNormal[0] !== note.surfaceNormal[0] ||
          existing.note.surfaceNormal[1] !== note.surfaceNormal[1] ||
          existing.note.surfaceNormal[2] !== note.surfaceNormal[2];

        existing.note = note;

        if (contentChanged) {
          this.updateEntryVisuals(existing);
        }

        if (posChanged) {
          this.positionBubbleEntry(existing, note);
          existing.spawnProgress = 0.55;
        }
      }
    }

    for (const listener of this.listeners) {
      listener(this.notes);
    }
  }

  update(deltaSeconds: number, activeCamera: THREE.Camera): void {
    this.pulseClock += deltaSeconds;

    for (const entry of this.entries.values()) {
      // Billboard action pill bar toward the active camera (VR headset or desktop)
      if (entry.actionBar.visible) {
        entry.actionBar.quaternion.copy(activeCamera.quaternion);
      }

      if (entry.spawnProgress < 1) {
        entry.spawnProgress = Math.min(1, entry.spawnProgress + deltaSeconds * 4.8);
        const t = entry.spawnProgress;
        const c1 = 1.70158;
        const c3 = c1 + 1;
        const eased = 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
        entry.sprite.scale.copy(entry.baseSpriteScale).multiplyScalar(Math.max(0.01, eased));
      } else if (entry.renderedState === 'listening' || entry.renderedState === 'applying') {
        const speed = entry.renderedState === 'listening' ? 6.5 : 3.8;
        const pulse = 1 + Math.sin(this.pulseClock * speed) * 0.035;
        entry.sprite.scale.copy(entry.baseSpriteScale).multiplyScalar(pulse);
      } else {
        entry.sprite.scale.copy(entry.baseSpriteScale);
      }
    }
  }

  private updateEntryVisuals(entry: BubbleEntry): void {
    const nextState = resolveVisualState(entry.note, entry.overrideState);
    entry.renderedState = nextState;

    const nextTex = createBubbleTexture(entry.note, nextState);
    (entry.sprite.material as THREE.SpriteMaterial).map = nextTex;
    (entry.sprite.material as THREE.SpriteMaterial).needsUpdate = true;
    entry.texture.dispose();
    entry.texture = nextTex;

    this.rebuildActionPills(entry, nextState);
  }

  private rebuildActionPills(entry: BubbleEntry, state: BubbleVisualState): void {
    // Dispose existing pills
    for (const pill of entry.pills) {
      if (this.hoveredPillMesh === pill.mesh) {
        this.hoveredPillMesh = null;
      }
      entry.actionBar.remove(pill.mesh);
      (pill.mesh.material as THREE.Material).dispose();
      pill.normalTex.dispose();
      pill.hoverTex.dispose();
    }
    entry.pills = [];

    type PillSpec = {
      action: BubbleActionType;
      label: string;
      bg: string;
      bgHover: string;
      border: string;
    };

    let specs: PillSpec[] = [];
    if (state === 'applied') {
      specs = [
        {
          action: 'resolve',
          label: '✓ Resolve',
          bg: 'rgba(16, 155, 102, 0.94)',
          bgHover: 'rgba(34, 197, 134, 0.98)',
          border: 'rgba(110, 231, 183, 0.9)',
        },
        {
          action: 'undo',
          label: '↩ Undo',
          bg: 'rgba(54, 65, 86, 0.94)',
          bgHover: 'rgba(217, 119, 36, 0.96)',
          border: 'rgba(180, 196, 220, 0.7)',
        },
      ];
    } else if (state === 'normal' || state === 'error') {
      specs = [
        {
          action: 'apply',
          label: state === 'error' ? '↻ Retry' : '✦ Apply',
          bg: 'rgba(108, 82, 245, 0.94)',
          bgHover: 'rgba(134, 108, 255, 0.98)',
          border: 'rgba(196, 181, 253, 0.9)',
        },
        {
          action: 'dismiss',
          label: '× Dismiss',
          bg: 'rgba(42, 50, 66, 0.92)',
          bgHover: 'rgba(185, 56, 68, 0.95)',
          border: 'rgba(155, 170, 195, 0.65)',
        },
      ];
    }

    if (specs.length === 0) {
      entry.actionBar.visible = false;
      return;
    }

    entry.actionBar.visible = true;
    const spacing = 0.27;
    const startX = -((specs.length - 1) * spacing) / 2;

    specs.forEach((spec, idx) => {
      const normalTex = createPillTexture(spec.label, spec.bg, spec.border);
      const hoverTex = createPillTexture(spec.label, spec.bgHover, '#ffffff');
      const mat = new THREE.MeshBasicMaterial({
        map: normalTex,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(this.pillGeometry, mat);
      mesh.position.set(startX + idx * spacing, 0, 0.02);
      mesh.renderOrder = 7;
      mesh.userData = {
        simeditorAction: spec.action,
        noteId: entry.note.id,
      };
      entry.actionBar.add(mesh);
      entry.pills.push({
        mesh,
        action: spec.action,
        normalTex,
        hoverTex,
      });
    });
  }

  private buildBubbleEntry(note: SceneNote): BubbleEntry {
    const bubbleGroup = new THREE.Group();
    bubbleGroup.name = `CommentBubble_${note.number}`;

    const dot = new THREE.Mesh(this.dotGeometry, this.dotMaterial);
    bubbleGroup.add(dot);

    const stemGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0.22, 0),
    ]);
    const stemLine = new THREE.Line(stemGeo, this.stemMaterial);
    bubbleGroup.add(stemLine);

    const initialState = resolveVisualState(note, null);
    const texture = createBubbleTexture(note, initialState);
    const spriteMat = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(spriteMat);
    const baseSpriteScale = new THREE.Vector3(0.58, 0.257, 1);
    sprite.center.set(0.5, 0.02);
    sprite.scale.copy(baseSpriteScale).multiplyScalar(0.01);
    sprite.renderOrder = 5;
    bubbleGroup.add(sprite);

    const actionBar = new THREE.Group();
    actionBar.name = `CommentActions_${note.number}`;
    bubbleGroup.add(actionBar);

    const entry: BubbleEntry = {
      note,
      overrideState: null,
      renderedState: initialState,
      group: bubbleGroup,
      stem: stemLine,
      sprite,
      texture,
      actionBar,
      pills: [],
      spawnProgress: 0,
      baseSpriteScale,
    };

    this.positionBubbleEntry(entry, note);
    this.rebuildActionPills(entry, initialState);
    return entry;
  }

  private positionBubbleEntry(entry: BubbleEntry, note: SceneNote): void {
    const anchor = new THREE.Vector3(...note.worldPosition);
    const normal = new THREE.Vector3(...note.surfaceNormal);
    if (normal.lengthSq() < 1e-4) {
      normal.set(0, 1, 0);
    } else {
      normal.normalize();
    }
    this.positionBubbleAt(entry, anchor, normal);
  }

  private positionBubbleAt(
    entry: BubbleEntry,
    anchor: THREE.Vector3,
    normal: THREE.Vector3
  ): void {
    const pinPos = anchor.clone().addScaledVector(normal, 0.015);
    entry.group.position.copy(pinPos);

    // Give a bit of room between anchor dot and bubble so the 3D action pills sit cleanly beneath the bubble
    const stemTip = new THREE.Vector3(
      normal.x * 0.1,
      Math.max(0.24, normal.y * 0.1 + 0.24),
      normal.z * 0.1
    );
    entry.stem.geometry.dispose();
    entry.stem.geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      stemTip,
    ]);
    entry.sprite.position.copy(stemTip);
    entry.actionBar.position.set(stemTip.x, stemTip.y - 0.055, stemTip.z);
  }

  private disposeEntry(entry: BubbleEntry): void {
    this.group.remove(entry.group);
    entry.stem.geometry.dispose();
    (entry.sprite.material as THREE.SpriteMaterial).dispose();
    entry.texture.dispose();
    for (const pill of entry.pills) {
      (pill.mesh.material as THREE.Material).dispose();
      pill.normalTex.dispose();
      pill.hoverTex.dispose();
    }
  }
}
