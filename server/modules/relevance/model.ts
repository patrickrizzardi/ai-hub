/*
 * Which embedding model RELEVANCE rules are matched with, and where its files live. This file has
 * no imports on purpose: the Dockerfile copies it, with bake.ts, into the build step that
 * downloads the model, so the image and the running hub read one set of constants.
 */

export const MODEL_ID = 'Xenova/bge-small-en-v1.5';

// The commit of the model repository the files are taken from, so a rebuilt image holds the same
// weights as the one the matching constants were tuned on (relevance/findRelevantRules.ts).
export const MODEL_REVISION = 'ea104dacec62c0de699686887e3f920caeb4f3e3';

// 8-bit weights: 34 MB, and the same ranking quality as the 32-bit file on the tuning fixture.
export const MODEL_DTYPE = 'q8';

// The files the hub loads, and the SHA-256 of each at MODEL_REVISION. The build refuses a download
// that does not match. The weights file is the one the library reads for MODEL_DTYPE.
export const MODEL_FILES: Record<string, string> = {
  'config.json': 'fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350',
  'tokenizer.json': 'd241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66',
  'tokenizer_config.json': '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
  'onnx/model_quantized.onnx': '6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4',
};

// The length of one vector the model returns.
export const MODEL_DIMENSIONS = 384;

// The model's input limit, special tokens included. Longer text is cut off silently.
export const MODEL_MAX_TOKENS = 512;

/*
 * Where the model files are: MODELS_DIR/MODEL_DIRECTORY, a plain directory in the layout the
 * library loads a local model from. Outside /app on purpose: compose bind-mounts the project over
 * /app, which would hide anything the image keeps there. The Dockerfile bakes the files in at
 * build time and the hub never downloads (embedder.ts turns remote models off).
 */
export const MODELS_DIR = Bun.env['MODELS_DIR'] ?? '/opt/models';
export const MODEL_DIRECTORY = 'bge-small-en-v1.5';
