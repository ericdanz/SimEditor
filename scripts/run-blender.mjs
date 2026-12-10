import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { findBlenderBinary } from './platform-utils.mjs';

const scriptPath = process.argv[2];
const extraArgs = process.argv.slice(3);

if (!scriptPath) {
  console.error('Usage: node scripts/run-blender.mjs <python-script> [args...]');
  process.exit(1);
}

const blenderBin = findBlenderBinary();
if (!blenderBin) {
  console.error(
    '[SimEditor] Could not find Blender. Install Blender or set BLENDER_BIN=/path/to/blender'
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
