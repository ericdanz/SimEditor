import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function isExecutableFile(filePath) {
  if (!filePath) return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves an executable across macOS and Linux by checking:
 * 1. An explicit environment variable override (e.g. BLENDER_BIN)
 * 2. Every directory in PATH
 * 3. Platform-specific fallback install locations
 */
export function resolveExecutable({ envVar, names = [], extraPaths = [] }) {
  if (envVar) {
    const fromEnv = process.env[envVar]?.trim();
    if (fromEnv && isExecutableFile(fromEnv)) {
      return fromEnv;
    }
  }

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const name of names) {
    for (const dir of pathDirs) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  for (const candidate of extraPaths) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  return null;
}

export function findBlenderBinary() {
  const home = os.homedir();
  const extraPaths =
    process.platform === 'darwin'
      ? [
          '/Applications/Blender.app/Contents/MacOS/Blender',
          '/opt/homebrew/bin/blender',
          '/usr/local/bin/blender',
        ]
      : [
          '/usr/bin/blender',
          '/usr/local/bin/blender',
          '/snap/bin/blender',
          '/opt/blender/blender',
          path.join(home, '.local', 'bin', 'blender'),
        ];

  return resolveExecutable({
    envVar: 'BLENDER_BIN',
    names: ['blender'],
    extraPaths,
  });
}

export function findAmpBinary() {
  const home = os.homedir();
  return resolveExecutable({
    envVar: 'AMP_BIN',
    names: ['amp'],
    extraPaths: [
      path.join(home, '.local', 'bin', 'amp'),
      path.join(home, '.amp', 'bin', 'amp'),
      '/opt/homebrew/bin/amp',
      '/usr/local/bin/amp',
      '/usr/bin/amp',
    ],
  });
}

export function findWhisperBinary() {
  const home = os.homedir();
  return resolveExecutable({
    envVar: 'WHISPER_BIN',
    names: ['whisper-cli', 'whisper-cpp'],
    extraPaths: [
      path.join(home, '.local', 'bin', 'whisper-cli'),
      '/opt/homebrew/bin/whisper-cli',
      '/usr/local/bin/whisper-cli',
      '/usr/bin/whisper-cli',
      path.join(home, '.local', 'bin', 'whisper-cpp'),
      '/opt/homebrew/bin/whisper-cpp',
      '/usr/local/bin/whisper-cpp',
      '/usr/bin/whisper-cpp',
    ],
  });
}

export function findFfmpegBinary() {
  return resolveExecutable({
    envVar: 'FFMPEG_BIN',
    names: ['ffmpeg'],
    extraPaths: [
      '/opt/homebrew/bin/ffmpeg',
      '/usr/local/bin/ffmpeg',
      '/usr/bin/ffmpeg',
      '/snap/bin/ffmpeg',
    ],
  });
}

export function getLanIps() {
  const interfaces = os.networkInterfaces();
  const ips = new Set();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        ips.add(entry.address);
      }
    }
  }
  return [...ips];
}

export function getExtraCertHosts() {
  const raw = process.env.SIMEDITOR_CERT_HOSTS || '';
  const dnsNames = new Set();
  const ips = new Set();

  for (const token of raw.split(',')) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    if (net.isIP(trimmed)) {
      ips.add(trimmed);
    } else {
      dnsNames.add(trimmed);
    }
  }

  return {
    dnsNames: [...dnsNames],
    ips: [...ips],
  };
}
