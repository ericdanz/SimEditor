import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const scriptPath = process.argv[2];
const extraArgs = process.argv.slice(3);

if (!scriptPath) {
  console.error('Usage: node scripts/run-blender.mjs <python-script> [args...]');
  process.exit(1);
}

function findBlenderBinary() {
  if (process.env.BLENDER_BIN && fs.existsSync(process.env.BLENDER_BIN)) {
    return process.env.BLENDER_BIN;
  }

  const macDefault = '/Applications/Blender.app/Contents/MacOS/Blender';
  if (fs.existsSync(macDefault)) {
    return macDefault;
  }

  const whichResult = spawnSync('which', ['blender'], { encoding: 'utf8' });
  if (whichResult.status === 0 && whichResult.stdout.trim()) {
    return whichResult.stdout.trim();
  }

  return null;
}

const blenderBin = findBlenderBinary();
if (!blenderBin) {
  console.error(
    '[SimEditor] Could not find Blender. Install Blender or set BLENDER_BIN=/path/to/Blender'
  );
  process.exit(1);
}

const resolvedScript = path.resolve(process.cwd(), scriptPath);
const args = ['--background', '--factory-startup', '--python', resolvedScript, '--', ...extraArgs];

console.log(`[SimEditor] Running Blender (${blenderBin}) -> ${scriptPath}`);
const result = spawnSync(blenderBin, args, { stdio: 'inherit' });

if (result.error) {
  console.error('[SimEditor] Failed to launch Blender:', result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 0);
