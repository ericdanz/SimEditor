import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import {
  findFfmpegBinary,
  findWhisperBinary,
  getExtraCertHosts,
  getLanIps,
} from './scripts/platform-utils.mjs';
import {
  applyNoteWithAstra,
  archiveResolvedNote,
  getEditorStatus,
  undoSceneRevision,
} from './scripts/scene-editor.mjs';

const execFileAsync = promisify(execFile);

const CERT_DIR = path.resolve(process.cwd(), '.certs');
const KEY_PATH = path.join(CERT_DIR, 'dev-key.pem');
const CERT_PATH = path.join(CERT_DIR, 'dev-cert.pem');
const SCENES_DIR = path.resolve(process.cwd(), 'public', 'scenes');
const NOTES_FILE = path.resolve(process.cwd(), 'scenes', 'notes.json');
const MODELS_DIR = path.resolve(process.cwd(), '.models');

interface StoredNote {
  id: string;
  number: number;
  objectName: string;
  blenderName?: string;
  simId?: string;
  simCategory?: string;
  worldPosition: [number, number, number];
  surfaceNormal: [number, number, number];
  localPosition?: [number, number, number];
  cameraPosition?: [number, number, number];
  cameraForward?: [number, number, number];
  cameraRight?: [number, number, number];
  text: string;
  source: string;
  status: 'open' | 'applying' | 'applied' | 'resolved' | 'error';
  lastRevisionId?: string;
  lastSummary?: string;
  lastError?: string;
  createdAt: string;
}

function resolveWhisperModel(): string | null {
  if (process.env.WHISPER_MODEL_PATH && fs.existsSync(process.env.WHISPER_MODEL_PATH)) {
    return process.env.WHISPER_MODEL_PATH;
  }
  const preferred = [
    path.join(MODELS_DIR, 'ggml-base.en.bin'),
    path.join(MODELS_DIR, 'ggml-small.en.bin'),
    path.join(MODELS_DIR, 'ggml-large-v3-turbo.bin'),
  ];
  for (const p of preferred) {
    if (fs.existsSync(p)) return p;
  }
  if (fs.existsSync(MODELS_DIR)) {
    const anyBin = fs.readdirSync(MODELS_DIR).find((f) => f.endsWith('.bin'));
    if (anyBin) return path.join(MODELS_DIR, anyBin);
  }
  return null;
}

function getWhisperSetup() {
  const whisperBin = findWhisperBinary();
  const ffmpegBin = findFfmpegBinary();
  const modelPath = resolveWhisperModel();
  return {
    whisperBin,
    ffmpegBin,
    modelPath,
    ready: Boolean(whisperBin && ffmpegBin && modelPath),
  };
}

function getWhisperSetupHint(setup: ReturnType<typeof getWhisperSetup>): string {
  const missing: string[] = [];
  if (!setup.whisperBin) missing.push('whisper-cli');
  if (!setup.ffmpegBin) missing.push('ffmpeg');
  if (!setup.modelPath) missing.push('whisper model');

  const installHint =
    process.platform === 'darwin'
      ? 'brew install whisper-cpp ffmpeg && npm run whisper:setup'
      : 'install ffmpeg + whisper-cli (or set WHISPER_BIN/FFMPEG_BIN) and run npm run whisper:setup';

  return `Missing ${missing.join(', ')} (${installHint})`;
}

function cleanWhisperText(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readNotes(): StoredNote[] {
  try {
    if (!fs.existsSync(NOTES_FILE)) return [];
    const raw = fs.readFileSync(NOTES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((n: StoredNote) => ({
      ...n,
      status: n.status || 'open',
    }));
  } catch {
    return [];
  }
}

function writeNotes(notes: StoredNote[], server: ViteDevServer): void {
  fs.mkdirSync(path.dirname(NOTES_FILE), { recursive: true });
  fs.writeFileSync(NOTES_FILE, JSON.stringify(notes, null, 2) + '\n', 'utf8');
  server.ws.send({
    type: 'custom',
    event: 'simeditor:notes-updated',
    data: { notes },
  });
}

function readBufferBody(req: IncomingMessage, maxBytes = 15 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const buf = await readBufferBody(req, 1024 * 1024);
  const text = buf.toString('utf8').trim();
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function extensionFromContentType(contentType: string | undefined): string {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('mp4') || ct.includes('m4a')) return '.m4a';
  if (ct.includes('ogg')) return '.ogg';
  if (ct.includes('wav')) return '.wav';
  return '.webm';
}

/**
 * Watches public/scenes/*.glb for live headset hot-reload, provides local
 * /api/notes persistence, /api/transcribe (whisper-cpp), and /api/editor
 * (Astra via amp CLI -> headless Blender -> snapshot undo).
 */
function simEditorServerPlugin(): Plugin {
  return {
    name: 'simeditor-server',
    configureServer(server) {
      fs.mkdirSync(SCENES_DIR, { recursive: true });
      server.watcher.add(SCENES_DIR);

      let debounceTimer: ReturnType<typeof setTimeout> | undefined;
      const notifyScene = (filePath: string) => {
        if (!filePath.endsWith('.glb') && !filePath.endsWith('.gltf')) return;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          const filename = path.basename(filePath);
          server.ws.send({
            type: 'custom',
            event: 'simeditor:scene-updated',
            data: {
              url: `/scenes/${filename}`,
              timestamp: Date.now(),
            },
          });
          server.config.logger.info(
            `[SimEditor] Scene updated (${filename}) — notified connected clients`
          );
        }, 250);
      };

      server.watcher.on('add', notifyScene);
      server.watcher.on('change', notifyScene);

      // Editor / Astra status endpoint
      server.middlewares.use('/api/editor', (req, res, next) => {
        const url = new URL(req.url ?? '/', 'https://localhost');
        const subPath = url.pathname.replace(/^\/+|\/+$/g, '');
        if (req.method === 'GET' && subPath === 'status') {
          sendJson(res, 200, getEditorStatus());
          return;
        }
        next();
      });

      // Global Scene Undo endpoint
      server.middlewares.use('/api/scene/undo', async (req, res, next) => {
        if (req.method !== 'POST') {
          next();
          return;
        }
        try {
          const result = await undoSceneRevision(undefined, server.config.logger);
          const notes = readNotes();
          for (const note of notes) {
            if (result.undoneNoteIds.includes(note.id)) {
              note.status = 'open';
              note.lastRevisionId = undefined;
              note.lastSummary = undefined;
              note.lastError = undefined;
            }
          }
          writeNotes(notes, server);
          sendJson(res, 200, { ok: true, revision: result.revision, notes });
        } catch (err) {
          sendJson(res, 400, { error: (err as Error).message });
        }
      });

      // Local Speech-to-Text API (/api/transcribe)
      server.middlewares.use('/api/transcribe', async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'https://localhost');
        const subPath = url.pathname.replace(/^\/+|\/+$/g, '');

        if (req.method === 'GET' && subPath === 'status') {
          const setup = getWhisperSetup();
          sendJson(res, 200, {
            ready: setup.ready,
            model: setup.modelPath ? path.basename(setup.modelPath) : null,
            hasWhisper: Boolean(setup.whisperBin),
            hasFfmpeg: Boolean(setup.ffmpegBin),
          });
          return;
        }

        if (req.method === 'POST' && !subPath) {
          const setup = getWhisperSetup();
          if (!setup.ready || !setup.whisperBin || !setup.ffmpegBin || !setup.modelPath) {
            sendJson(res, 503, {
              error: `Local Whisper not ready. ${getWhisperSetupHint(setup)}.`,
            });
            return;
          }

          const startedAt = Date.now();
          const id = crypto.randomUUID();
          const inputExt = extensionFromContentType(req.headers['content-type']);
          const inputPath = path.join(os.tmpdir(), `simeditor-audio-${id}${inputExt}`);
          const wavPath = path.join(os.tmpdir(), `simeditor-audio-${id}.wav`);

          try {
            const audioBuf = await readBufferBody(req);
            if (audioBuf.length < 100) {
              sendJson(res, 400, { error: 'Empty audio recording' });
              return;
            }

            fs.writeFileSync(inputPath, audioBuf);

            await execFileAsync(setup.ffmpegBin, [
              '-y',
              '-loglevel',
              'error',
              '-i',
              inputPath,
              '-ar',
              '16000',
              '-ac',
              '1',
              '-c:a',
              'pcm_s16le',
              wavPath,
            ]);

            const { stdout } = await execFileAsync(setup.whisperBin, [
              '-m',
              setup.modelPath,
              '-f',
              wavPath,
              '-nt',
              '-np',
              '-l',
              'en',
            ]);

            const text = cleanWhisperText(stdout);
            const durationMs = Date.now() - startedAt;
            server.config.logger.info(
              `[SimEditor] Transcribed (${durationMs}ms): ${text ? `"${text}"` : '(no speech)'}`
            );
            sendJson(res, 200, { text, durationMs });
          } catch (err) {
            server.config.logger.error(
              `[SimEditor] Transcription failed: ${(err as Error).message}`
            );
            sendJson(res, 500, { error: (err as Error).message });
          } finally {
            try {
              if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
              if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);
            } catch {
              // Ignore temp cleanup errors
            }
          }
          return;
        }

        next();
      });

      // Local REST API for spatial object notes & Astra actions
      server.middlewares.use('/api/notes', async (req, res, next) => {
        try {
          const url = new URL(req.url ?? '/', 'https://localhost');
          const parts = url.pathname
            .replace(/^\/+|\/+$/g, '')
            .split('/')
            .filter(Boolean);
          const idMatch = parts[0] || '';
          const action = parts[1] || '';

          if (req.method === 'GET' && !idMatch) {
            sendJson(res, 200, { notes: readNotes() });
            return;
          }

          // POST /api/notes/:id/apply — send comment to Astra via amp CLI and hot-reload scene
          if (req.method === 'POST' && idMatch && action === 'apply') {
            const notes = readNotes();
            const target = notes.find((n) => n.id === idMatch);
            if (!target) {
              sendJson(res, 404, { error: 'Note not found' });
              return;
            }

            target.status = 'applying';
            target.lastError = undefined;
            writeNotes(notes, server);

            try {
              const revision = await applyNoteWithAstra(target, server.config.logger);
              const latestNotes = readNotes();
              const latestTarget = latestNotes.find((n) => n.id === idMatch);
              if (latestTarget) {
                latestTarget.status = 'applied';
                latestTarget.lastRevisionId = revision.revisionId;
                latestTarget.lastSummary = revision.summary;
                latestTarget.lastError = undefined;
                writeNotes(latestNotes, server);
              }
              sendJson(res, 200, {
                note: latestTarget ?? target,
                revision,
                notes: latestNotes,
              });
            } catch (err) {
              const latestNotes = readNotes();
              const latestTarget = latestNotes.find((n) => n.id === idMatch);
              if (latestTarget) {
                latestTarget.status = 'error';
                latestTarget.lastError = (err as Error).message;
                writeNotes(latestNotes, server);
              }
              sendJson(res, 500, {
                error: (err as Error).message,
                note: latestTarget ?? target,
                notes: latestNotes,
              });
            }
            return;
          }

          // POST /api/notes/:id/resolve — archive and remove comment bubble
          if (req.method === 'POST' && idMatch && action === 'resolve') {
            const notes = readNotes();
            const target = notes.find((n) => n.id === idMatch);
            if (!target) {
              sendJson(res, 404, { error: 'Note not found' });
              return;
            }
            archiveResolvedNote(target);
            const nextNotes = notes.filter((n) => n.id !== idMatch);
            writeNotes(nextNotes, server);
            server.config.logger.info(
              `[SimEditor] Resolved #${target.number} ${target.objectName}`
            );
            sendJson(res, 200, { resolved: target, notes: nextNotes });
            return;
          }

          // POST /api/notes/:id/undo — rollback this note's Blender snapshot and hot-reload scene
          if (req.method === 'POST' && idMatch && action === 'undo') {
            const notes = readNotes();
            const target = notes.find((n) => n.id === idMatch);
            if (!target) {
              sendJson(res, 404, { error: 'Note not found' });
              return;
            }
            if (!target.lastRevisionId) {
              sendJson(res, 400, { error: 'This note has no applied change to undo.' });
              return;
            }

            const result = await undoSceneRevision(target.lastRevisionId, server.config.logger);
            const latestNotes = readNotes();
            for (const n of latestNotes) {
              if (result.undoneNoteIds.includes(n.id) || n.id === idMatch) {
                n.status = 'open';
                n.lastRevisionId = undefined;
                n.lastSummary = undefined;
                n.lastError = undefined;
              }
            }
            writeNotes(latestNotes, server);
            sendJson(res, 200, { ok: true, revision: result.revision, notes: latestNotes });
            return;
          }

          if (req.method === 'POST' && !idMatch) {
            const body = await readJsonBody(req);
            const notes = readNotes();
            const objectName =
              typeof body.objectName === 'string' && body.objectName.trim()
                ? body.objectName.trim()
                : 'Object';
            const blenderName =
              typeof body.blenderName === 'string' && body.blenderName.trim()
                ? body.blenderName.trim()
                : undefined;
            const simId =
              typeof body.simId === 'string' && body.simId.trim() ? body.simId.trim() : undefined;
            const simCategory =
              typeof body.simCategory === 'string' ? body.simCategory : undefined;
            const worldPosition: [number, number, number] = Array.isArray(body.worldPosition)
              ? (body.worldPosition.slice(0, 3).map(Number) as [number, number, number])
              : [0, 1, 0];
            const surfaceNormal: [number, number, number] = Array.isArray(body.surfaceNormal)
              ? (body.surfaceNormal.slice(0, 3).map(Number) as [number, number, number])
              : [0, 1, 0];
            const localPosition = Array.isArray(body.localPosition)
              ? (body.localPosition.slice(0, 3).map(Number) as [number, number, number])
              : undefined;
            const cameraPosition = Array.isArray(body.cameraPosition)
              ? (body.cameraPosition.slice(0, 3).map(Number) as [number, number, number])
              : undefined;
            const cameraForward = Array.isArray(body.cameraForward)
              ? (body.cameraForward.slice(0, 3).map(Number) as [number, number, number])
              : undefined;
            const cameraRight = Array.isArray(body.cameraRight)
              ? (body.cameraRight.slice(0, 3).map(Number) as [number, number, number])
              : undefined;
            const incomingText =
              typeof body.text === 'string' && body.text.trim() ? body.text.trim() : undefined;
            const source = typeof body.source === 'string' ? body.source : 'desktop-click';

            // Enforce one comment bubble per object (match by simId, or fallback to objectName)
            const existing = notes.find((n) =>
              simId ? n.simId === simId : !n.simId && n.objectName === objectName
            );

            if (existing) {
              if (blenderName) existing.blenderName = blenderName;
              existing.worldPosition = worldPosition;
              existing.surfaceNormal = surfaceNormal;
              if (localPosition) existing.localPosition = localPosition;
              if (cameraPosition) existing.cameraPosition = cameraPosition;
              if (cameraForward) existing.cameraForward = cameraForward;
              if (cameraRight) existing.cameraRight = cameraRight;
              if (incomingText) {
                existing.text = incomingText;
                existing.status = 'open';
                existing.lastError = undefined;
              }
              existing.source = source;
              writeNotes(notes, server);
              server.config.logger.info(
                `[SimEditor] Updated #${existing.number} ${existing.objectName} (${existing.source})`
              );
              sendJson(res, 200, { note: existing, notes, updated: true });
              return;
            }

            const nextNumber = notes.reduce((max, n) => Math.max(max, n.number || 0), 0) + 1;

            const newNote: StoredNote = {
              id: crypto.randomUUID(),
              number: nextNumber,
              objectName,
              blenderName,
              simId,
              simCategory,
              worldPosition,
              surfaceNormal,
              localPosition,
              cameraPosition,
              cameraForward,
              cameraRight,
              text: incomingText ?? 'Marked for review',
              source,
              status: 'open',
              createdAt: new Date().toISOString(),
            };

            notes.push(newNote);
            writeNotes(notes, server);
            server.config.logger.info(
              `[SimEditor] Marked #${newNote.number} ${newNote.objectName} (${newNote.source})`
            );
            sendJson(res, 201, { note: newNote, notes, updated: false });
            return;
          }

          if (req.method === 'PATCH' && idMatch && !action) {
            const body = await readJsonBody(req);
            const notes = readNotes();
            const target = notes.find((n) => n.id === idMatch);
            if (!target) {
              sendJson(res, 404, { error: 'Note not found' });
              return;
            }
            if (typeof body.text === 'string') {
              target.text = body.text.trim() || 'Marked for review';
              target.status = 'open';
              target.lastError = undefined;
            }
            writeNotes(notes, server);
            sendJson(res, 200, { note: target, notes });
            return;
          }

          if (req.method === 'DELETE' && !action) {
            if (!idMatch) {
              writeNotes([], server);
              sendJson(res, 200, { notes: [] });
              return;
            }
            const notes = readNotes();
            const nextNotes = notes.filter((n) => n.id !== idMatch);
            if (nextNotes.length === notes.length) {
              sendJson(res, 404, { error: 'Note not found' });
              return;
            }
            writeNotes(nextNotes, server);
            sendJson(res, 200, { notes: nextNotes });
            return;
          }

          next();
        } catch (err) {
          sendJson(res, 400, { error: (err as Error).message });
        }
      });

      server.httpServer?.once('listening', () => {
        const address = server.httpServer?.address();
        const port = typeof address === 'object' && address ? address.port : 5173;
        const protocol = server.config.server.https ? 'https' : 'http';
        const ips = getLanIps();
        const extraHosts = getExtraCertHosts();
        const whisper = getWhisperSetup();
        const editor = getEditorStatus();
        const missingEditorDeps = [
          !editor.ampBin && 'amp CLI',
          !editor.blenderBin && 'Blender',
          !editor.hasActiveBlend && 'scenes/active.blend',
        ].filter(Boolean);

        console.log('\n  [SimEditor] Meta Quest 3 connection URLs:');
        if (ips.length > 0 || extraHosts.dnsNames.length > 0 || extraHosts.ips.length > 0) {
          for (const ip of new Set([...ips, ...extraHosts.ips])) {
            console.log(`    Network: ${protocol}://${ip}:${port}`);
          }
          for (const host of extraHosts.dnsNames) {
            console.log(`    Host:    ${protocol}://${host}:${port}`);
          }
        } else {
          console.log(`    Local:   ${protocol}://localhost:${port}`);
        }
        console.log(
          `    USB:     adb reverse tcp:${port} tcp:${port}  ->  ${protocol}://localhost:${port}`
        );
        console.log(
          `    Voice:   ${
            whisper.ready
              ? `Local Whisper ready (${path.basename(whisper.modelPath!)})`
              : `Not configured — ${getWhisperSetupHint(whisper)}`
          }`
        );
        console.log(
          `    Astra:   ${
            editor.ready
              ? `Ready via amp CLI (${editor.model})`
              : `Not configured — missing ${missingEditorDeps.join(', ')}`
          }\n`
        );
      });
    },
  };
}

const useHttp = process.env.SIMEDITOR_HTTP === '1';
const hasCerts = fs.existsSync(KEY_PATH) && fs.existsSync(CERT_PATH);
const devPort = Number(process.env.SIMEDITOR_PORT || process.env.PORT || 5173);
const previewPort = Number(process.env.SIMEDITOR_PREVIEW_PORT || 4173);

export default defineConfig({
  plugins: [simEditorServerPlugin()],
  server: {
    host: true,
    port: devPort,
    strictPort: true,
    https:
      !useHttp && hasCerts
        ? {
            key: fs.readFileSync(KEY_PATH),
            cert: fs.readFileSync(CERT_PATH),
          }
        : undefined,
  },
  preview: {
    host: true,
    port: previewPort,
    https:
      !useHttp && hasCerts
        ? {
            key: fs.readFileSync(KEY_PATH),
            cert: fs.readFileSync(CERT_PATH),
          }
        : undefined,
  },
});
