import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtinExtensionsDir } from '../paths';
import { presenceExtensionFolder } from './build';

/*
 * The built extension the launch binds into the editor (build.ts). Medium tier. Bugs caught: a build
 * that leaves no loadable extension (the editor would start with no presence and no error), a
 * manifest VS Code cannot load as a built-in (no main, no engine), an earlier build's folder kept
 * for ever, and the same build being made twice.
 */

let dataRoot = '';

beforeAll(async () => {
  dataRoot = await mkdtemp(join(tmpdir(), 'presence-build-'));
  Bun.env['EDITOR_DATA_ROOT'] = dataRoot;
});

afterAll(async () => {
  await rm(dataRoot, { recursive: true, force: true });
});

test('the built folder holds a manifest and a bundle that exports activate, and older builds are removed', async () => {
  await mkdir(join(builtinExtensionsDir(), 'hub-presence-0000000000000000'), { recursive: true });
  const folder = await presenceExtensionFolder();
  expect(await presenceExtensionFolder()).toBe(folder);
  expect(await readdir(builtinExtensionsDir())).toEqual([folder.split('/').at(-1) ?? '']);
  const manifest = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  expect(manifest).toMatchObject({
    name: 'hub-presence',
    main: './extension.js',
    engines: { vscode: expect.stringMatching(/^\^1\./) },
  });
  const bundle = await readFile(join(folder, 'extension.js'), 'utf8');
  expect(bundle).toContain('module.exports');
  expect(bundle).toContain('activate');
  // the editor supplies vscode; the bundle must not carry or fail to find it
  expect(bundle).toContain('require("vscode")');
});
