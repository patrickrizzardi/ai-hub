import { constants } from 'node:fs';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sequelize } from '../../database/models';
import EditorSettings from '../../database/models/EditorSettings';

// cspell:words openvscode JSONC

/*
 * The Editor's settings of each user (docs/editor.md, "## Settings"): one row per user (migration
 * 85), applied to every editor that user opens, in every project.
 *
 * Where VS Code keeps them. openvscode-server's browser workbench keeps its User settings in the
 * browser's own storage for the editor's origin, never on the server, so the hub cannot see them.
 * What the server does read is its machine settings, `<user-data-dir>/Machine/settings.json`, which
 * the workbench shows as the Settings editor's Remote tab and applies over the User tab. So the hub
 * writes that file before the server starts (seedSettings): HUB_DEFAULTS with the user's row over
 * them, and HUB_ENFORCED over both. A setting the file defines is changed in that file: the colour
 * theme picker, for one, writes to the Remote settings when they hold the theme, which they always
 * do here.
 *
 * Reading back. The file sits in a folder the sandbox writes, and what the row holds is written
 * into the user's editors of every other project, so nothing that can run code may pass through
 * it. readSettingsFile opens it without following a symlink, refuses anything but a regular file of
 * at most MAX_FILE_BYTES, parses it as JSONC (comments and trailing commas, as VS Code writes it),
 * and keeps only filterSettings' share: names on ALLOWED, each a boolean, a finite number or a
 * string of at most MAX_STRING characters, never an array or object, at most MAX_KEYS of them. The
 * allowlist is appearance and editing preferences only; nothing that names a path, a program, its
 * arguments, a shell, a terminal profile, a task, an environment, a URL or a proxy is on it. A file
 * that is missing, refused or does not parse changes nothing.
 *
 * Saving as a delta. One user can have editors open in several projects at once, each with its
 * own file. Each running editor keeps the settings it last seeded or saved (its snapshot); a sync
 * saves only what changed against that snapshot (deltaOf: names set to a new value, names removed)
 * onto the row, in one transaction that locks it (saveDelta), and the snapshot moves on. The row
 * is never replaced whole, so one editor's sync never undoes another's. A value equal to the hub's
 * default is dropped from the row (applyDelta), so the row holds only what the user changed. An
 * editor sees another editor's later changes only at its next launch.
 */

export type SettingValue = boolean | number | string;
export type Settings = Readonly<Record<string, SettingValue>>;

// What every editor starts with, under the user's own settings.
export const HUB_DEFAULTS: Settings = {
  'workbench.colorTheme': 'Default Dark Modern',
  // hides the Chat panel, its title bar button and Copilot's status item (proven by a run of
  // openvscode-server 1.109.5; docs/editor.md)
  'chat.disableAIFeatures': true,
};

/*
 * Written over the user's settings at every launch and never read back (not on ALLOWED, and kept
 * out of the snapshot). Workspace trust is off (launch.ts), so without this a folder-open task in
 * any root's .vscode/tasks.json, an agent's read-only worktree included, runs as soon as the editor
 * opens, with write access to the owner's worktrees and the project's extensions folder.
 */
export const HUB_ENFORCED: Settings = {
  'task.allowAutomaticTasks': 'off',
};

// What the settings file is seeded with: the defaults, the user's row over them, HUB_ENFORCED last.
export const seededSettings = (stored: Settings): Settings => ({
  ...HUB_DEFAULTS,
  ...stored,
  ...HUB_ENFORCED,
});

// The settings that may be read back from a sandbox and written into the user's other editors.
const ALLOWED: ReadonlySet<string> = new Set([
  'workbench.colorTheme',
  'workbench.iconTheme',
  'workbench.productIconTheme',
  'workbench.preferredDarkColorTheme',
  'workbench.preferredLightColorTheme',
  'workbench.preferredHighContrastColorTheme',
  'workbench.preferredHighContrastLightColorTheme',
  'window.autoDetectColorScheme',
  'window.zoomLevel',
  'editor.fontSize',
  'editor.fontFamily',
  'editor.fontLigatures',
  'editor.fontWeight',
  'editor.lineHeight',
  'editor.tabSize',
  'editor.insertSpaces',
  'editor.wordWrap',
  'editor.minimap.enabled',
  'editor.renderWhitespace',
  'editor.lineNumbers',
  'editor.bracketPairColorization.enabled',
  'editor.cursorStyle',
  'editor.cursorBlinking',
  'editor.smoothScrolling',
  'files.autoSave',
  'files.autoSaveDelay',
  'files.trimTrailingWhitespace',
  'files.insertFinalNewline',
  'terminal.integrated.fontSize',
  'terminal.integrated.fontFamily',
  'explorer.compactFolders',
  'chat.disableAIFeatures',
]);

export const MAX_KEYS = 60;
export const MAX_STRING = 200;
export const MAX_FILE_BYTES = 256 * 1024;
// how often a running editor's file is read back
export const SYNC_EVERY_MS = 60_000;

// Postgres jsonb refuses a NUL and a lone surrogate half, and one such value would fail every save
// of the editor that holds it, so a string with either, or any other control character, is not kept.
const isPlainText = (value: string): boolean =>
  value.isWellFormed() && ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

const isSettingValue = (value: unknown): value is SettingValue =>
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value)) ||
  (typeof value === 'string' && value.length <= MAX_STRING && isPlainText(value));

// The share of `raw` the hub keeps (see the header); anything that is not an object keeps nothing.
export const filterSettings = (raw: unknown): Record<string, SettingValue> => {
  const kept: Record<string, SettingValue> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return kept;
  let count = 0;
  for (const [name, value] of Object.entries(raw)) {
    if (count >= MAX_KEYS) break;
    if (!ALLOWED.has(name) || !isSettingValue(value)) continue;
    kept[name] = value;
    count += 1;
  }
  return kept;
};

const parseObject = (text: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = Bun.JSONC.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

// oxlint-disable-next-line no-bitwise -- open's flags are a bit set
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/*
 * The kept settings of the file at `path`, or null when it is missing, a symlink, not a regular
 * file, over MAX_FILE_BYTES, or not a JSONC object. Only the file itself can be swapped from inside
 * the sandbox (its folder is a mount point there, launch.ts), so O_NOFOLLOW on the open and an
 * fstat of the handle pin what is read. O_NONBLOCK keeps a FIFO from holding the open.
 */
export const readSettingsFile = async (
  path: string,
): Promise<Record<string, SettingValue> | null> => {
  const handle = await open(path, READ_FLAGS).catch(() => null);
  if (handle === null) return null;
  try {
    const found = await handle.stat();
    if (!found.isFile() || found.size > MAX_FILE_BYTES) return null;
    // one byte past the limit, so a file that grew after the fstat is refused too
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_FILE_BYTES) return null;
    const parsed = parseObject(buffer.toString('utf8', 0, bytesRead));
    return parsed === null ? null : filterSettings(parsed);
  } finally {
    await handle.close();
  }
};

export interface Delta {
  set: Record<string, SettingValue>;
  removed: Array<string>;
}

// What changed from `before` to `after`: names with a new or different value, and names gone.
export const deltaOf = (before: Settings, after: Settings): Delta => ({
  set: Object.fromEntries(
    Object.entries(after).filter(
      ([name, value]) => !Object.hasOwn(before, name) || before[name] !== value,
    ),
  ),
  removed: Object.keys(before).filter((name) => !Object.hasOwn(after, name)),
});

export const isEmptyDelta = (delta: Delta): boolean =>
  delta.removed.length === 0 && Object.keys(delta.set).length === 0;

// The row after `delta`: only the names it touches change, and a value equal to the default goes.
export const applyDelta = (stored: Settings, delta: Delta): Record<string, SettingValue> => {
  const removed = new Set(delta.removed);
  const merged = {
    ...Object.fromEntries(Object.entries(stored).filter(([name]) => !removed.has(name))),
    ...delta.set,
  };
  return Object.fromEntries(
    Object.entries(merged).filter(
      ([name, value]) => !Object.hasOwn(HUB_DEFAULTS, name) || HUB_DEFAULTS[name] !== value,
    ),
  );
};

// The user's stored settings, as filterSettings keeps them.
const storedSettings = async (userId: number): Promise<Record<string, SettingValue>> =>
  filterSettings((await EditorSettings.findByPk(userId))?.settings ?? {});

// Applies `delta` to the user's row, made if missing, under a lock on it.
export const saveDelta = async (userId: number, delta: Delta): Promise<void> => {
  await sequelize.transaction(async (transaction) => {
    await EditorSettings.bulkCreate([{ userId }], { ignoreDuplicates: true, transaction });
    const row = await EditorSettings.findByPk(userId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const settings = applyDelta(filterSettings(row?.settings ?? {}), delta);
    await EditorSettings.update(
      { settings, updatedAt: new Date() },
      { where: { userId }, transaction },
    );
  });
};

// The user-data folder of a launch and the settings file in it (launch.ts binds both folders).
export const userDataDir = (scratch: string): string => join(scratch, 'user-data');
export const machineDir = (scratch: string): string => join(userDataDir(scratch), 'Machine');
const settingsFile = (scratch: string): string => join(machineDir(scratch), 'settings.json');

export interface SettingsSync {
  // reads the file back every SYNC_EVERY_MS from now until finish
  startTimer: () => void;
  // the last read back, once the server has exited and before its scratch goes; never throws
  finish: () => Promise<void>;
}

/*
 * Makes the launch's user-data and Machine folders in `scratch`, writes the settings file, and
 * returns the sync that reads it back for the user. A failure to read the user's row is logged and
 * the launch goes on with the defaults alone: the row is then only ever changed by what the owner
 * changes in this editor.
 */
export const seedSettings = async (userId: number, scratch: string): Promise<SettingsSync> => {
  await mkdir(machineDir(scratch), { recursive: true, mode: 0o700 });
  const stored = await storedSettings(userId).catch((error: unknown) => {
    console.error(
      `Reading the Editor settings of user ${userId} failed; using the defaults`,
      error,
    );
    return {};
  });
  let snapshot: Settings = { ...HUB_DEFAULTS, ...stored };
  const file = settingsFile(scratch);
  await writeFile(file, `${JSON.stringify(seededSettings(stored), null, 2)}\n`, { mode: 0o600 });

  let running: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let finished = false;

  const syncOnce = async (): Promise<void> => {
    const current = await readSettingsFile(file);
    if (current === null) return;
    const delta = deltaOf(snapshot, current);
    if (isEmptyDelta(delta)) return;
    await saveDelta(userId, delta);
    snapshot = current;
  };

  // one sync at a time: a tick while one runs is skipped
  const sync = async (): Promise<void> => {
    running ??= syncOnce()
      .catch((error: unknown) => {
        console.error(`Saving the Editor settings of user ${userId} failed`, error);
      })
      .finally(() => {
        running = null;
      });
    return running;
  };

  return {
    startTimer: () => {
      if (finished) return;
      // sync logs its own failures and never rejects
      timer ??= setInterval(() => {
        sync().catch(() => undefined);
      }, SYNC_EVERY_MS);
    },
    finish: async () => {
      finished = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
      await running;
      await sync();
    },
  };
};
