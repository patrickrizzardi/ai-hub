import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const bundled = async (entryFile: string): Promise<string> => {
  const built = await Bun.build({
    entrypoints: [fileURLToPath(new URL(`./viewerMarks/${entryFile}`, import.meta.url))],
    target: 'browser',
    format: 'iife',
    minify: { whitespace: true, syntax: true, identifiers: false },
  });
  const [output] = built.outputs;
  if (!built.success || output === undefined) {
    throw new Error(`Bundling ${entryFile} failed: ${built.logs.map(String).join('; ')}`);
  }
  const source = (await output.text()).trim();
  if (/<\/script|<!--/iu.test(source)) {
    throw new Error(`${entryFile} holds text that would end its script tag early`);
  }
  return source;
};

export const MARK_LAYER_SCRIPT = await bundled('markLayerEntry.ts');
export const FRAME_REPORTER_SCRIPT = await bundled('frameReporterEntry.ts');
export const MARK_LAYER_SCRIPT_HASH = createHash('sha256')
  .update(MARK_LAYER_SCRIPT)
  .digest('base64');
