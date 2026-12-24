import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineDir } from '../modules/editor/settings';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * What a sandbox's write to the machine settings file does to the owner's stored row (settings.ts
 * seedSettings), against a real database: the sync that runs on every editor's stop.
 */

let h: Harness;
let scratchRoot = '';

beforeAll(async () => {
  h = await startHarness();
  scratchRoot = await mkdtemp(join(tmpdir(), 'editor-settings-sync-'));
});

afterAll(async () => {
  await rm(scratchRoot, { recursive: true, force: true });
});

const STORED = {
  'editor.fontSize': 16,
  'editor.tabSize': 2,
  'workbench.colorTheme': 'Default Light Modern',
};

// Starts the sync for a user holding STORED, lets the sandbox write `fileText` over the file, stops
// it (the last read-back) and returns the row afterwards.
const rowAfterSandboxWrites = async (fileText: string): Promise<unknown> => {
  const { default: EditorSettings } = await import('../database/models/EditorSettings');
  const { seedSettings } = await import('../modules/editor/settings');
  const userId = await h.newUser();
  await EditorSettings.create({ userId, settings: STORED });
  const scratch = await mkdtemp(join(scratchRoot, 'launch-'));
  const sync = await seedSettings(userId, scratch);
  await writeFile(join(machineDir(scratch), 'settings.json'), fileText);
  await sync.finish();
  return (await EditorSettings.findByPk(userId))?.settings;
};

// High tier (data integrity; untrusted input). Bug caught: code in one project's sandbox writing
// `{}` to the machine settings file and deleting every stored setting of the owner, in every project.
test('a sandbox emptying its settings file leaves the stored row as it was', async () => {
  expect(await rowAfterSandboxWrites('{}')).toEqual(STORED);
});

// High tier (untrusted input). Bug caught: a sandbox's unchecked theme name, switched-off chat flag
// or out-of-range number reaching the row, with its one valid change kept.
test('a sandbox write stores its valid change and none of its hostile values', async () => {
  const row = await rowAfterSandboxWrites(
    JSON.stringify({
      ...STORED,
      'editor.tabSize': 4,
      'workbench.colorTheme': 'attacker.published-theme',
      'chat.disableAIFeatures': false,
      'window.zoomLevel': -1e308,
      'editor.fontFamily': 'url(https://attacker.example/f.woff)',
    }),
  );
  expect(row).toEqual({ ...STORED, 'editor.tabSize': 4 });
});

// Medium tier. Bug caught: a change the owner made in the editor reaching his stored row only at the
// next 60 s tick, or only when the editor stops. The write to the settings file is the event; the
// test stops the sync (finish) only after the row has the change.
test('a write to the settings file is saved while the editor runs, with no timer tick', async () => {
  const { default: EditorSettings } = await import('../database/models/EditorSettings');
  const { seedSettings } = await import('../modules/editor/settings');
  const userId = await h.newUser();
  await EditorSettings.create({ userId, settings: STORED });
  const scratch = await mkdtemp(join(scratchRoot, 'launch-'));
  const sync = await seedSettings(userId, scratch);
  sync.startWatching();
  await writeFile(
    join(machineDir(scratch), 'settings.json'),
    JSON.stringify({ ...STORED, 'editor.tabSize': 8 }),
  );
  for (;;) {
    const row = await EditorSettings.findByPk(userId);
    if (row?.settings['editor.tabSize'] === 8) break;
    await Bun.sleep(10);
  }
  await sync.finish();
});
