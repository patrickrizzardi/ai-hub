import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MODEL_DIRECTORY, MODEL_FILES, MODEL_ID, MODEL_REVISION, MODELS_DIR } from './model';

/*
 * Run once by the Dockerfile: downloads the embedding model's files at the pinned commit into
 * MODELS_DIR/MODEL_DIRECTORY and checks each against its recorded SHA-256, so a build either holds
 * exactly the weights the matching constants were tuned on or fails. bakeCheck.ts runs next, in a
 * new process, and proves the hub can load what this left. Not part of the running hub.
 */

for (const [file, expected] of Object.entries(MODEL_FILES)) {
  const url = `https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}/${file}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Downloading ${file} answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  if (actual !== expected) throw new Error(`${file} has SHA-256 ${actual}, expected ${expected}`);
  const path = join(MODELS_DIR, MODEL_DIRECTORY, file);
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, bytes);
}
console.log(`Downloaded ${MODEL_ID}@${MODEL_REVISION} into ${join(MODELS_DIR, MODEL_DIRECTORY)}`);
