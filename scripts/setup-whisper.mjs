import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MODELS_DIR = path.resolve(process.cwd(), '.models');
const modelArgIdx = process.argv.indexOf('--model');
const modelName =
  modelArgIdx !== -1 && process.argv[modelArgIdx + 1]
    ? process.argv[modelArgIdx + 1]
    : process.env.WHISPER_MODEL || 'base.en';

const filename = modelName.endsWith('.bin') ? modelName : `ggml-${modelName}.bin`;
const destPath = path.join(MODELS_DIR, filename);
const url = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${filename}`;

if (fs.existsSync(destPath) && fs.statSync(destPath).size > 1_000_000) {
  console.log(`[SimEditor] Whisper model already present: ${destPath}`);
  process.exit(0);
}

fs.mkdirSync(MODELS_DIR, { recursive: true });
console.log(`[SimEditor] Downloading Whisper model (${filename}) from Hugging Face…`);

try {
  execFileSync('curl', ['-fL', '--progress-bar', '-o', destPath, url], { stdio: 'inherit' });
  console.log(`[SimEditor] Saved Whisper model: ${destPath}`);
} catch (error) {
  if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
  console.error('[SimEditor] Failed to download Whisper model:', error.message);
  process.exit(1);
}
