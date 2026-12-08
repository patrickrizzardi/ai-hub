import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { builtinExtensionsDir } from '../paths';

/*
 * Builds the presence extension from this folder's source into a folder VS Code can load as a
 * built-in extension: package.json (manifest.json here) and extension.js, one CommonJS file with
 * valibot and the shared contract bundled in, `vscode` left to the editor. The launch (launch.ts)
 * binds the result read-only into the editor's sandbox, so project code can never replace it.
 */

const SOURCE = join(import.meta.dir, 'extension.ts');
const MANIFEST = join(import.meta.dir, 'manifest.json');
const BUILD_PREFIX = 'hub-presence-';

/*
 * Writes the built extension into `folder` (made when missing). Throws, naming the first error,
 * when the bundle fails. Time and memory are those of one small bundle.
 */
export const buildPresenceExtension = async (folder: string): Promise<void> => {
  const result = await Bun.build({
    entrypoints: [SOURCE],
    target: 'node',
    format: 'cjs',
    external: ['vscode'],
    minify: false,
    sourcemap: 'none',
  });
  const [bundle] = result.outputs;
  if (!result.success || bundle === undefined) {
    const [first] = result.logs;
    throw new Error(`The presence extension did not build: ${first?.message ?? 'no output'}`);
  }
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'extension.js'), await bundle.text());
  await writeFile(join(folder, 'package.json'), await Bun.file(MANIFEST).text());
};

let built: Promise<string> | null = null;

/*
 * The folder holding the built extension, built once per process into the editors' data folder
 * under a name that carries a hash of its content (so a folder an earlier build left is never
 * reused with changed code), and with the folders of older builds removed. The same promise is
 * returned to every caller; a failed build is tried again by the next call.
 */
export const presenceExtensionFolder = async (): Promise<string> => {
  built ??= (async (): Promise<string> => {
    const parent = builtinExtensionsDir();
    await mkdir(parent, { recursive: true });
    const scratch = await mkdtemp(join(parent, '.build-'));
    try {
      await buildPresenceExtension(scratch);
      const hash = createHash('sha256');
      for (const name of ['extension.js', 'package.json']) {
        hash.update(await Bun.file(join(scratch, name)).bytes());
      }
      const folder = join(parent, `${BUILD_PREFIX}${hash.digest('hex').slice(0, 16)}`);
      await rm(folder, { recursive: true, force: true });
      await rename(scratch, folder);
      for (const name of await readdir(parent)) {
        if (name.startsWith(BUILD_PREFIX) && join(parent, name) !== folder) {
          await rm(join(parent, name), { recursive: true, force: true });
        }
      }
      return folder;
    } catch (error) {
      await rm(scratch, { recursive: true, force: true });
      throw error;
    }
  })();
  built.catch(() => {
    built = null;
  });
  return built;
};
