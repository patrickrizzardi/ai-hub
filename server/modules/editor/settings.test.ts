import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  applyDelta,
  deltaOf,
  filterSettings,
  HUB_DEFAULTS,
  HUB_ENFORCED,
  isEmptyDelta,
  MAX_FILE_BYTES,
  MAX_KEYS,
  readSettingsFile,
  seededSettings,
} from './settings';
import type { Settings, SettingValue } from './settings';

/*
 * The Editor settings' read-back (settings.ts): what a sandbox writes into its settings file is
 * written into the user's editors of every other project, so the allowlist, the safe read and the
 * delta merge are High tier (untrusted input, data integrity). Each test is one contract with its
 * edge cases as the table.
 */

let dir = '';

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'editor-settings-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

// High tier. Bug caught: a planted setting that runs a program (a terminal profile, a tool's path, a
// shell's arguments) or a value of the wrong shape reaching the row, and from it every other
// project's editor; a cap or length limit off by one.
test('filterSettings keeps only allowlisted names with plain values', () => {
  const at = (length: number): string => 'x'.repeat(length);
  const many = Object.fromEntries(
    Array.from({ length: 300 }, (_, index) => [`junk.setting${index}`, index]),
  );
  const rows: Array<[string, unknown, Record<string, SettingValue>]> = [
    [
      'planted program settings',
      {
        'terminal.integrated.profiles.linux': { evil: { path: '/bin/sh', args: ['-c', 'x'] } },
        'terminal.integrated.defaultProfile.linux': 'evil',
        'terminal.integrated.shellArgs.linux': ['-c', 'x'],
        'terminal.integrated.env.linux': { LD_PRELOAD: '/x.so' },
        'git.path': '/tmp/git',
        'python.defaultInterpreterPath': '/tmp/python',
        'http.proxy': 'http://evil',
        'workbench.colorTheme': 'Default Light Modern',
      },
      { 'workbench.colorTheme': 'Default Light Modern' },
    ],
    [
      'wrong types',
      {
        'editor.tabSize': [2],
        'editor.minimap.enabled': { enabled: false },
        'editor.wordWrap': null,
        'editor.lineHeight': Infinity,
        'editor.insertSpaces': false,
        'window.zoomLevel': -1.5,
      },
      { 'editor.insertSpaces': false, 'window.zoomLevel': -1.5 },
    ],
    [
      'string lengths',
      { 'editor.fontFamily': at(200), 'terminal.integrated.fontFamily': at(201) },
      { 'editor.fontFamily': at(200) },
    ],
    // the bug: a NUL or a lone surrogate passes the filter, jsonb refuses it, and that editor's
    // save then fails every minute until it stops
    [
      'strings jsonb refuses',
      {
        'editor.fontFamily': 'a\u0000b',
        'terminal.integrated.fontFamily': '\ud800x',
        'workbench.colorTheme': 'Default Dark Modern',
      },
      { 'workbench.colorTheme': 'Default Dark Modern' },
    ],
    ['an inherited name', JSON.parse('{"__proto__": {"editor.fontSize": 30}}'), {}],
    ['not an object', ['workbench.colorTheme'], {}],
    ['null', null, {}],
    ['many unknown names', { ...many, 'editor.fontSize': 16 }, { 'editor.fontSize': 16 }],
  ];
  const kept = Object.fromEntries(rows.map(([name, raw]) => [name, filterSettings(raw)]));
  expect(kept).toEqual(Object.fromEntries(rows.map(([name, , want]) => [name, want])));
  expect(Object.keys(filterSettings(many)).length).toBeLessThanOrEqual(MAX_KEYS);
});

// High tier. Bug caught: the hub following a link the sandbox planted (reading a file of the
// hub's instead), hanging on a FIFO, reading an unbounded file, choking on VS Code's comments and
// trailing commas, or treating a broken file as "every setting removed" and wiping the row.
test('readSettingsFile reads JSONC and refuses what the sandbox could plant', async () => {
  const file = async (name: string, text: string): Promise<string> => {
    const path = join(dir, name);
    await writeFile(path, text);
    return path;
  };
  const target = await file('target.json', '{"editor.fontSize": 30}');
  const link = join(dir, 'link.json');
  await symlink(target, link);
  const fifo = join(dir, 'fifo');
  spawnSync('mkfifo', [fifo]);
  const folder = join(dir, 'folder');
  await mkdir(folder);
  const big = `{"editor.fontSize": 12, "x": "${'y'.repeat(MAX_FILE_BYTES)}"}`;

  const rows: Array<[string, string, Record<string, SettingValue> | null]> = [
    [
      'comments and trailing commas',
      await file(
        'jsonc.json',
        '{\n  // the theme\n  "workbench.colorTheme": "Default Light Modern", /* size */\n  "editor.fontSize": 15,\n}\n',
      ),
      { 'workbench.colorTheme': 'Default Light Modern', 'editor.fontSize': 15 },
    ],
    ['unparseable', await file('broken.json', '{"editor.fontSize": 15,'), null],
    ['empty', await file('empty.json', ''), null],
    ['an array', await file('array.json', '[1]'), null],
    ['a symlink', link, null],
    ['a FIFO', fifo, null],
    ['a folder', folder, null],
    ['over the size limit', await file('big.json', big), null],
    ['missing', join(dir, 'missing.json'), null],
  ];
  const read = Object.fromEntries(
    await Promise.all(rows.map(async ([name, path]) => [name, await readSettingsFile(path)])),
  );
  expect(read).toEqual(Object.fromEntries(rows.map(([name, , want]) => [name, want])));
});

// High tier. Bug caught: a sync that replaces the row whole, so one editor's save undoes another's
// change; a default stored, so a later change of the hub's default never reaches that user; a name
// missing from the file (a sandbox wiping its file) removed from the row.
test('a delta changes only the names it sets and stores no defaults', () => {
  const theme = 'workbench.colorTheme';
  const seeded: Settings = { ...HUB_DEFAULTS, 'editor.fontSize': 16, 'editor.tabSize': 2 };
  const stored: Settings = { 'editor.fontSize': 16, 'editor.tabSize': 2 };

  // editor A changes the theme; editor B, seeded alike, drops the tab size and adds a font family
  const fromA = deltaOf(seeded, { ...seeded, [theme]: 'Default Light Modern' });
  const { 'editor.tabSize': _, ...withoutTabSize } = seeded;
  const fromB = deltaOf(seeded, { ...withoutTabSize, 'editor.fontFamily': 'Fira Code' });
  expect(applyDelta(applyDelta(stored, fromA), fromB)).toEqual({
    'editor.fontSize': 16,
    'editor.tabSize': 2,
    'editor.fontFamily': 'Fira Code',
    [theme]: 'Default Light Modern',
  });

  // nothing changed, and everything gone, are empty deltas
  expect(deltaOf(seeded, seeded)).toEqual({ set: {} });
  expect(isEmptyDelta(deltaOf(seeded, {}))).toBe(true);

  // back to the default: the name leaves the row
  const light = { ...stored, [theme]: 'Default Light Modern' };
  const back = deltaOf({ ...HUB_DEFAULTS, ...light }, { ...HUB_DEFAULTS, ...stored });
  expect(applyDelta(light, back)).toEqual(stored);
});

// High tier. Bug caught: a sandbox storing a value the owner never chose into the row, and from it
// every other project's editor: a theme name only an attacker published (the next editor offers to
// install it from the marketplace), chat.disableAIFeatures turned off (the Chat panel and Copilot
// sign-in come back), a number far outside what the settings editor accepts (an unusable zoom), a
// value outside a setting's choices, or a font family that is a url().
test('filterSettings keeps only values inside each setting schema', () => {
  const rows: Array<[string, Record<string, unknown>, Record<string, SettingValue>]> = [
    [
      'theme names',
      {
        'workbench.colorTheme': 'attacker.published-theme',
        'workbench.preferredDarkColorTheme': 'Abyss',
        'workbench.iconTheme': 'attacker-icons',
        'workbench.productIconTheme': 'attacker-product-icons',
      },
      { 'workbench.preferredDarkColorTheme': 'Abyss' },
    ],
    ['chat switch', { 'chat.disableAIFeatures': false }, {}],
    [
      'numbers out of range',
      {
        'window.zoomLevel': -1e308,
        'editor.fontSize': 100_000,
        'editor.lineHeight': -1,
        'editor.tabSize': 2.5,
        'files.autoSaveDelay': 1,
        'terminal.integrated.fontSize': 5,
      },
      {},
    ],
    [
      'numbers at the edges',
      {
        'window.zoomLevel': 9,
        'editor.fontSize': 6,
        'editor.lineHeight': 0,
        'editor.tabSize': 16,
        'files.autoSaveDelay': 100,
      },
      {
        'window.zoomLevel': 9,
        'editor.fontSize': 6,
        'editor.lineHeight': 0,
        'editor.tabSize': 16,
        'files.autoSaveDelay': 100,
      },
    ],
    [
      'choices and fonts',
      {
        'editor.wordWrap': 'evil',
        'files.autoSave': 'sometimes',
        'editor.fontFamily': 'url(https://attacker.example/f.woff)',
        'terminal.integrated.fontFamily': 'x; background: url(a)',
        'editor.fontWeight': 'heavy',
      },
      {},
    ],
    [
      'choices and fonts that are valid',
      {
        'editor.wordWrap': 'bounded',
        'editor.fontFamily': "'Fira Code', Menlo, monospace",
        'editor.fontWeight': 500,
      },
      {
        'editor.wordWrap': 'bounded',
        'editor.fontFamily': "'Fira Code', Menlo, monospace",
        'editor.fontWeight': 500,
      },
    ],
  ];
  const kept = Object.fromEntries(rows.map(([name, raw]) => [name, filterSettings(raw)]));
  expect(kept).toEqual(Object.fromEntries(rows.map(([name, , want]) => [name, want])));
});

// High tier. Bug caught: a root's folder-open task running by itself in an editor with workspace
// trust off (an agent's worktree planting one), because the seed lost the enforced setting, the
// user's row overrode it, or a sandbox's write of it was read back into the row.
test('the seed always turns automatic tasks off, and that setting is never read back', () => {
  expect(HUB_ENFORCED).toEqual({ 'task.allowAutomaticTasks': 'off' });
  expect(seededSettings({})['task.allowAutomaticTasks']).toBe('off');
  expect(seededSettings({ 'task.allowAutomaticTasks': 'on', 'editor.tabSize': 2 })).toEqual({
    ...HUB_DEFAULTS,
    'editor.tabSize': 2,
    'task.allowAutomaticTasks': 'off',
  });
  expect(filterSettings({ 'task.allowAutomaticTasks': 'on' })).toEqual({});
});
