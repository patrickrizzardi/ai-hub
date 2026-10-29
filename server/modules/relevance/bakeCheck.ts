import { transformersEmbedder } from './embedder';
import { MODEL_DIMENSIONS } from './model';

/*
 * Run by the Dockerfile after bake.ts, in a new process: loads the model through the hub's own
 * embedder, which allows no download, and embeds one sentence. An image whose model files are
 * missing or incomplete fails to build instead of failing at the first rule match.
 */

const vector = await transformersEmbedder.embedQuery('probe');
const length = Math.hypot(...vector);
if (vector.length !== MODEL_DIMENSIONS || Math.abs(length - 1) > 1e-3) {
  throw new Error(`The baked model returned ${vector.length} values of length ${length}`);
}
console.log(`The baked model loads offline (${vector.length} values)`);
