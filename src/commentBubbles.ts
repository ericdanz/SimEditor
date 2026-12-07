import * as THREE from 'three';
import type { CreateNoteInput, NoteSource, SceneNote } from './types';

export type BubbleVisualState = 'normal' | 'listening' | 'transcribing';

interface BubbleEntry {
  note: SceneNote;
  visualState: BubbleVisualState;
  group: THREE.Group;
  stem: THREE.Line;
  sprite: THREE.Sprite;
  texture: THREE.CanvasTexture;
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

function createBubbleTexture(
  note: SceneNote,
  visualState: BubbleVisualState = 'normal'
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

  // Soft shadow
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;

  // Speech bubble body + bottom pointer tail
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
  ctx.quadraticCurveTo(cardX, cardY + cardH, xOrZero(cardX), cardY + cardH - radius);
  ctx.lineTo(cardX, cardY + radius);
  ctx.quadraticCurveTo(cardX, cardY, cardX + radius, cardY);
  ctx.closePath();

  const grad = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
  if (visualState === 'listening') {
    grad.addColorStop(0, 'rgba(46, 20, 29, 0.97)');
    grad.addColorStop(1, 'rgba(26, 13, 20, 0.97)');
  } else if (visualState === 'transcribing') {
    grad.addColorStop(0, 'rgba(43, 32, 17, 0.97)');
    grad.addColorStop(1, 'rgba(24, 19, 12, 0.97)');
  } else {
    grad.addColorStop(0, 'rgba(20, 29, 45, 0.96)');
    grad.addColorStop(1, 'rgba(13, 19, 31, 0.96)');
  }
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  // Accent border based on state
  ctx.lineWidth = 4.5;
  if (visualState === 'listening') {
    ctx.strokeStyle = 'rgba(255, 96, 112, 0.96)';
  } else if (visualState === 'transcribing') {
    ctx.strokeStyle = 'rgba(255, 185, 74, 0.95)';
  } else {
    ctx.strokeStyle = 'rgba(98, 182, 255, 0.92)';
  }
  ctx.stroke();

  // Number badge pill (#1 or REC)
  const badgeText = visualState === 'listening' ? 'REC' : `#${note.number}`;
  ctx.font = '700 26px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const badgeWidth = Math.max(66, ctx.measureText(badgeText).width + 28);
  const badgeX = cardX + 24;
  const badgeY = cardY + 24;
  const badgeH = 44;

  drawRoundedRect(ctx, badgeX, badgeY, badgeWidth, badgeH, 14);
  ctx.fillStyle =
    visualState === 'listening'
      ? '#e84355'
      : visualState === 'transcribing'
        ? '#d98a1c'
        : '#3884ff';
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(badgeText, badgeX + badgeWidth / 2, badgeY + badgeH / 2 + 1);

  // Source / state pill (top-right)
  const sourceLabel =
    visualState === 'listening'
      ? 'Mic On'
      : visualState === 'transcribing'
        ? 'Whisper'
        : (SOURCE_LABELS[note.source] ?? note.source);
  ctx.font = '600 21px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const sourceWidth = ctx.measureText(sourceLabel).width + 24;
  const sourceX = cardX + cardW - sourceWidth - 22;
  const sourceY = cardY + 28;
  drawRoundedRect(ctx, sourceX, sourceY, sourceWidth, 34, 12);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
  ctx.fill();
  ctx.fillStyle =
    visualState === 'listening'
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

  // Divider line
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cardX + 24, cardY + 84);
  ctx.lineTo(cardX + cardW - 24, cardY + 84);
  ctx.stroke();

  // Body text (wrapped up to 3 lines for spoken notes)
  const bodyText =
    visualState === 'listening'
      ? 'Listening… speak your note (pinch again or pause to finish)'
      : visualState === 'transcribing'
        ? 'Transcribing locally with Whisper…'
        : note.text;

  ctx.font = '500 27px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillStyle =
    visualState === 'listening'
      ? '#ffd7dc'
      : visualState === 'transcribing'
        ? '#ffe7be'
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

function xOrZero(val: number): number {
  return val;
}

export class CommentBubbleManager {
  readonly group = new THREE.Group();

  private readonly entries = new Map<string, BubbleEntry>();
  private readonly listeners = new Set<(notes: SceneNote[]) => void>();
  private readonly dotGeometry = new THREE.SphereGeometry(0.018, 16, 16);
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

  setBubbleVisualState(noteId: string, visualState: BubbleVisualState): void {
    const entry = this.entries.get(noteId);
    if (!entry || entry.visualState === visualState) return;
    entry.visualState = visualState;
    this.refreshTexture(entry);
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

  async updateNoteText(id: string, text: string): Promise<void> {
    try {
      const res = await fetch(`/api/notes/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { notes?: SceneNote[] };
      if (Array.isArray(data.notes)) {
        this.syncNotes(data.notes);
      }
    } catch (err) {
      console.error('[SimEditor] Failed to update note:', err);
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
        const textChanged =
          existing.note.text !== note.text ||
          existing.note.objectName !== note.objectName ||
          existing.note.source !== note.source;
        const posChanged =
          existing.note.worldPosition[0] !== note.worldPosition[0] ||
          existing.note.worldPosition[1] !== note.worldPosition[1] ||
          existing.note.worldPosition[2] !== note.worldPosition[2] ||
          existing.note.surfaceNormal[0] !== note.surfaceNormal[0] ||
          existing.note.surfaceNormal[1] !== note.surfaceNormal[1] ||
          existing.note.surfaceNormal[2] !== note.surfaceNormal[2];

        existing.note = note;

        if (textChanged) {
          this.refreshTexture(existing);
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

  update(deltaSeconds: number): void {
    this.pulseClock += deltaSeconds;

    for (const entry of this.entries.values()) {
      if (entry.spawnProgress < 1) {
        entry.spawnProgress = Math.min(1, entry.spawnProgress + deltaSeconds * 4.8);
        const t = entry.spawnProgress;
        const c1 = 1.70158;
        const c3 = c1 + 1;
        const eased = 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
        entry.sprite.scale.copy(entry.baseSpriteScale).multiplyScalar(Math.max(0.01, eased));
      } else if (entry.visualState === 'listening') {
        const pulse = 1 + Math.sin(this.pulseClock * 6.5) * 0.035;
        entry.sprite.scale.copy(entry.baseSpriteScale).multiplyScalar(pulse);
      } else {
        entry.sprite.scale.copy(entry.baseSpriteScale);
      }
    }
  }

  private refreshTexture(entry: BubbleEntry): void {
    const nextTex = createBubbleTexture(entry.note, entry.visualState);
    (entry.sprite.material as THREE.SpriteMaterial).map = nextTex;
    (entry.sprite.material as THREE.SpriteMaterial).needsUpdate = true;
    entry.texture.dispose();
    entry.texture = nextTex;
  }

  private buildBubbleEntry(note: SceneNote): BubbleEntry {
    const bubbleGroup = new THREE.Group();
    bubbleGroup.name = `CommentBubble_${note.number}`;

    const dot = new THREE.Mesh(this.dotGeometry, this.dotMaterial);
    bubbleGroup.add(dot);

    const stemGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0.16, 0),
    ]);
    const stemLine = new THREE.Line(stemGeo, this.stemMaterial);
    bubbleGroup.add(stemLine);

    const texture = createBubbleTexture(note, 'normal');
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

    const entry: BubbleEntry = {
      note,
      visualState: 'normal',
      group: bubbleGroup,
      stem: stemLine,
      sprite,
      texture,
      spawnProgress: 0,
      baseSpriteScale,
    };
    this.positionBubbleEntry(entry, note);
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

    const pinPos = anchor.clone().addScaledVector(normal, 0.015);
    entry.group.position.copy(pinPos);

    const stemTip = new THREE.Vector3(
      normal.x * 0.1,
      Math.max(0.16, normal.y * 0.1 + 0.16),
      normal.z * 0.1
    );
    entry.stem.geometry.dispose();
    entry.stem.geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      stemTip,
    ]);
    entry.sprite.position.copy(stemTip);
  }

  private disposeEntry(entry: BubbleEntry): void {
    this.group.remove(entry.group);
    entry.group.traverse((obj) => {
      if (obj instanceof THREE.Line) {
        obj.geometry.dispose();
      }
    });
    (entry.sprite.material as THREE.SpriteMaterial).dispose();
    entry.texture.dispose();
  }
}
