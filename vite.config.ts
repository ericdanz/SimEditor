import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, type Plugin, type ViteDevServer } from 'vite';

const CERT_DIR = path.resolve(process.cwd(), '.certs');
const KEY_PATH = path.join(CERT_DIR, 'dev-key.pem');
const CERT_PATH = path.join(CERT_DIR, 'dev-cert.pem');
const SCENES_DIR = path.resolve(process.cwd(), 'public', 'scenes');
const NOTES_FILE = path.resolve(process.cwd(), 'scenes', 'notes.json');

interface StoredNote {
  id: string;
  number: number;
  objectName: string;
  simId?: string;
  simCategory?: string;
  worldPosition: [number, number, number];
  surfaceNormal: [number, number, number];
  localPosition?: [number, number, number];
  text: string;
  source: string;
  createdAt: string;
}

function getLanIps(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        ips.push(entry.address);
      }
    }
  }
  return ips;
}

function readNotes(): StoredNote[] {
  try {
    if (!fs.existsSync(NOTES_FILE)) return [];
    const raw = fs.readFileSync(NOTES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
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

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

/**
 * Watches public/scenes/*.glb for live headset hot-reload and provides a local
 * /api/notes endpoint backed by scenes/notes.json with live WebSocket sync.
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

      // Local REST API for spatial object notes
      server.middlewares.use('/api/notes', async (req, res, next) => {
        try {
          const url = new URL(req.url ?? '/', 'https://localhost');
          const idMatch = url.pathname.replace(/^\/+|\/+$/g, '');

          if (req.method === 'GET' && !idMatch) {
            sendJson(res, 200, { notes: readNotes() });
            return;
          }

          if (req.method === 'POST' && !idMatch) {
            const body = await readJsonBody(req);
            const notes = readNotes();
            const nextNumber = notes.reduce((max, n) => Math.max(max, n.number || 0), 0) + 1;
            const objectName =
              typeof body.objectName === 'string' && body.objectName.trim()
                ? body.objectName.trim()
                : 'Object';

            const newNote: StoredNote = {
              id: crypto.randomUUID(),
              number: nextNumber,
              objectName,
              simId: typeof body.simId === 'string' ? body.simId : undefined,
              simCategory: typeof body.simCategory === 'string' ? body.simCategory : undefined,
              worldPosition: Array.isArray(body.worldPosition)
                ? (body.worldPosition.slice(0, 3).map(Number) as [number, number, number])
                : [0, 1, 0],
              surfaceNormal: Array.isArray(body.surfaceNormal)
                ? (body.surfaceNormal.slice(0, 3).map(Number) as [number, number, number])
                : [0, 1, 0],
              localPosition: Array.isArray(body.localPosition)
                ? (body.localPosition.slice(0, 3).map(Number) as [number, number, number])
                : undefined,
              text:
                typeof body.text === 'string' && body.text.trim()
                  ? body.text.trim()
                  : 'Marked for review',
              source: typeof body.source === 'string' ? body.source : 'desktop-click',
              createdAt: new Date().toISOString(),
            };

            notes.push(newNote);
            writeNotes(notes, server);
            server.config.logger.info(
              `[SimEditor] Marked #${newNote.number} ${newNote.objectName} (${newNote.source})`
            );
            sendJson(res, 201, { note: newNote, notes });
            return;
          }

          if (req.method === 'PATCH' && idMatch) {
            const body = await readJsonBody(req);
            const notes = readNotes();
            const target = notes.find((n) => n.id === idMatch);
            if (!target) {
              sendJson(res, 404, { error: 'Note not found' });
              return;
            }
            if (typeof body.text === 'string') {
              target.text = body.text.trim() || 'Marked for review';
            }
            writeNotes(notes, server);
            sendJson(res, 200, { note: target, notes });
            return;
          }

          if (req.method === 'DELETE') {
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

        console.log('\n  [SimEditor] Meta Quest 3 connection URLs:');
        if (ips.length > 0) {
          for (const ip of ips) {
            console.log(`    Wi-Fi:  ${protocol}://${ip}:${port}`);
          }
        } else {
          console.log(`    Local:  ${protocol}://localhost:${port}`);
        }
        console.log(
          `    USB:    adb reverse tcp:${port} tcp:${port}  ->  ${protocol}://localhost:${port}\n`
        );
      });
    },
  };
}

const useHttp = process.env.SIMEDITOR_HTTP === '1';
const hasCerts = fs.existsSync(KEY_PATH) && fs.existsSync(CERT_PATH);

export default defineConfig({
  plugins: [simEditorServerPlugin()],
  server: {
    host: true,
    port: 5173,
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
    port: 4173,
    https:
      !useHttp && hasCerts
        ? {
            key: fs.readFileSync(KEY_PATH),
            cert: fs.readFileSync(CERT_PATH),
          }
        : undefined,
  },
});
