import { afterAll, beforeAll, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { machineDir } from '../modules/editor/settings';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { tempDirs } from './tempDir';
import { until } from './polling';

/*
 * What a sandbox's write to the machine settings file does to the owner's stored row (settings.ts
 * seedSettings), against a real database: the sync that runs on every editor's stop.
 */

let h: Harness;
const temp = tempDirs();
let scratchRoot = '';

beforeAll(async () => {
  h = await startHarness();
  scratchRoot = await temp.make('editor-settings-sync-');
});

afterAll(async () => {
  await temp.removeAll();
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
  const scratch = await temp.make('launch-', scratchRoot);
  const sync = await seedSettings(userId, scratch);
  await writeFile(join(machineDir(scratch), 'settings.json'), fileText);
  await sync.finish();
  return (await EditorSettings.findByPk(userId))?.settings;
};

test("High: a sandbox emptying its settings file leaves the stored row as it was (bug: code in one project's sandbox writing `{}` to the machine settings file and deleting every stored setting of the owner, in every project)", async () => {
  expect(await rowAfterSandboxWrites('{}')).toEqual(STORED);
});

test("High: a sandbox write stores its valid change and none of its hostile values (bug: a sandbox's unchecked theme name, switched-off chat flag or out-of-range number reaching the row, with its one valid change kept)", async () => {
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

test('Medium: a write to the settings file is saved while the editor runs, with no timer tick (bug: a change the owner made in the editor reaching his stored row only at the next 60 s tick, or only when the editor stops. The write to the settings file is the event; the test stops the sync (finish) only after the row has the change)', async () => {
  const { default: EditorSettings } = await import('../database/models/EditorSettings');
  const { seedSettings } = await import('../modules/editor/settings');
  const userId = await h.newUser();
  await EditorSettings.create({ userId, settings: STORED });
  const scratch = await temp.make('launch-', scratchRoot);
  const sync = await seedSettings(userId, scratch);
  sync.startWatching();
  await writeFile(
    join(machineDir(scratch), 'settings.json'),
    JSON.stringify({ ...STORED, 'editor.tabSize': 8 }),
  );
  await until(
    async () => (await EditorSettings.findByPk(userId))?.settings['editor.tabSize'] === 8,
    {
      unlimited: true,
      intervalMs: 10,
    },
  );
  await sync.finish();
});
