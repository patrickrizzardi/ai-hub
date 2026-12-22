import * as v from 'valibot';
import HubSettings from '../../database/models/HubSettings';
import type { HubSettingsAttributes } from '../../database/models/HubSettings';
import {
  hubChoiceNames,
  hubChoiceSpecs,
  hubListNames,
  hubListSpecs,
  hubSettingNames,
  hubSettingSpecs,
  hubToggleNames,
  hubToggleSpecs,
  HubSettingsPatchSchema,
  isAllowedValue,
  listRefusal,
} from '../../../shared/validation/HubSettings';
import type { DependencyGate } from '../../../shared/validation/Board';
import type {
  HubChoiceName,
  HubChoiceSetting,
  HubListName,
  HubListSetting,
  HubSetting,
  HubSettingName,
  HubSettingValues,
  HubToggleName,
  HubToggleSetting,
  HubSettingsView,
} from '../../../shared/validation/HubSettings';

/*
 * The one owner of the hub's settings (shared/validation/HubSettings.ts): everything that needs a
 * setting asks hubSettings() on each use, and only updateHubSettings writes them.
 *
 * A value comes from the stored row (migration 24), else the default. A stored null, and a stored
 * value outside the setting's bounds (with a warning, once per value), fall through to the
 * default. No environment variable is read: the Settings page is the only override.
 *
 * The row is cached in this process and dropped on every write, which is enough while the hub is
 * one process: nothing else writes the row. A second hub process sharing the database would need
 * the cache to expire or listen for changes.
 *
 * A choice setting (taskDependencyGate) follows the same sources with its option list as the
 * bounds; a toggle (refuseContextLimitWorkers, autoNameSessions) the same, with true or false.
 *
 * Transport: HTTP only (transport/http/settings.ts). A PATCH returns the full settings, which the
 * client swaps into its state; no websocket message is sent, because nothing changes the settings
 * behind a client's back, and a client reloads them over GET on page load and on reconnect.
 */

type Row = Pick<
  HubSettingsAttributes,
  HubSettingName | HubListName | HubChoiceName | HubToggleName | 'updatedAt'
>;

// The row as last read or written; a write replaces it once the update is done.
let cached: Promise<Row> | null = null;

const loadRow = async (): Promise<Row> => {
  const row = await HubSettings.findByPk(1);
  if (row === null) throw new Error('The hubSettings row is missing; run the migrations');
  return row.get({ plain: true });
};

const storedRow = async (): Promise<Row> => {
  if (cached !== null) return cached;
  const loading = loadRow();
  cached = loading;
  // a failed read is not kept, so the next call tries again
  loading.catch(() => {
    if (cached === loading) cached = null;
  });
  return loading;
};

const warned = new Set<string>();

const warnOnce = (key: string, message: string): void => {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
};

// The stored value; null when nothing is stored or what is stored is out of bounds.
const fromRow = (name: HubSettingName, row: Row): number | null => {
  const value = row[name];
  if (value === null) return null;
  if (isAllowedValue(name, value)) return value;
  warnOnce(`row:${name}=${value}`, `The stored ${name} (${value}) is out of bounds; ignored`);
  return null;
};

const settingOf = (name: HubSettingName, row: Row): HubSetting => {
  const { fallback } = hubSettingSpecs[name];
  const stored = fromRow(name, row);
  if (stored !== null) return { value: stored, source: 'stored', stored, fallback };
  return { value: fallback, source: 'default', stored: null, fallback };
};

const listFromRow = (name: HubListName, row: Row): Array<number> | null => {
  const values = row[name];
  if (values === null) return null;
  const refusal = listRefusal(name, values);
  if (refusal === null) return values.toSorted((first, second) => first - second);
  warnOnce(
    `row:${name}=${values.join(',')}`,
    `The stored ${name} is not allowed (${refusal}); ignored`,
  );
  return null;
};

const listOf = (name: HubListName, row: Row): HubListSetting => {
  const fallback = [...hubListSpecs[name].fallback];
  const stored = listFromRow(name, row);
  if (stored !== null) return { value: stored, source: 'stored', stored, fallback };
  return { value: fallback, source: 'default', stored: null, fallback };
};

// A choice setting's value if it is one of the setting's options, else null.
const optionOf = (name: HubChoiceName, value: string | null | undefined): DependencyGate | null => {
  const options: ReadonlyArray<DependencyGate> = hubChoiceSpecs[name].options;
  return options.find((option) => option === value) ?? null;
};

const choiceOf = (name: HubChoiceName, row: Row): HubChoiceSetting => {
  const { fallback } = hubChoiceSpecs[name];
  const storedRaw = row[name];
  const stored = optionOf(name, storedRaw);
  if (storedRaw !== null && stored === null) {
    warnOnce(
      `row:${name}=${storedRaw}`,
      `The stored ${name} (${storedRaw}) is not an option; ignored`,
    );
  }
  if (stored !== null) return { value: stored, source: 'stored', stored, fallback };
  return { value: fallback, source: 'default', stored: null, fallback };
};

const toggleOf = (name: HubToggleName, row: Row): HubToggleSetting => {
  const { fallback } = hubToggleSpecs[name];
  const stored = row[name];
  if (stored !== null) return { value: stored, source: 'stored', stored, fallback };
  return { value: fallback, source: 'default', stored: null, fallback };
};

const viewOf = (row: Row): HubSettingsView => {
  const entries = hubSettingNames.map((name) => [name, settingOf(name, row)] as const);
  return {
    ...(Object.fromEntries(entries) as Record<HubSettingName, HubSetting>),
    contextNudgeLevels: listOf('contextNudgeLevels', row),
    taskDependencyGate: choiceOf('taskDependencyGate', row),
    refuseContextLimitWorkers: toggleOf('refuseContextLimitWorkers', row),
    autoNameSessions: toggleOf('autoNameSessions', row),
    updatedAt: row.updatedAt.toISOString(),
  };
};

// The values in force.
export const hubSettings = async (): Promise<HubSettingValues> => {
  const row = await storedRow();
  const entries = hubSettingNames.map((name) => [name, settingOf(name, row).value] as const);
  return {
    ...(Object.fromEntries(entries) as Record<HubSettingName, number>),
    contextNudgeLevels: listOf('contextNudgeLevels', row).value,
    taskDependencyGate: choiceOf('taskDependencyGate', row).value,
    refuseContextLimitWorkers: toggleOf('refuseContextLimitWorkers', row).value,
    autoNameSessions: toggleOf('autoNameSessions', row).value,
  };
};

// Every setting with where its value comes from, as GET /api/v1/settings returns it.
export const findHubSettings = async (): Promise<HubSettingsView> => viewOf(await storedRow());

// Writes run one after another, so the cache always ends holding the last one written.
let writes: Promise<unknown> = Promise.resolve();

type Changes = Partial<Record<HubSettingName, number | null>> &
  Partial<Record<HubListName, Array<number> | null>> &
  Partial<Record<HubChoiceName, DependencyGate | null>> &
  Partial<Record<HubToggleName, boolean | null>>;

const write = async (changes: Changes): Promise<Row> => {
  cached = null;
  const [, rows] = await HubSettings.update(
    { ...changes, updatedAt: new Date() },
    { where: { id: 1 }, returning: true },
  );
  const [row] = rows;
  if (row === undefined) throw new Error('The hubSettings row is missing; run the migrations');
  const written: Row = row.get({ plain: true });
  // replaces anything a read made while the update ran, which may hold the old values
  cached = Promise.resolve(written);
  return written;
};

/*
 * Stores the settings the input names (null clears one) and returns them all. Invalid input throws
 * ValiError (400) and writes nothing. An empty input writes nothing and returns the settings.
 */
export const updateHubSettings = async (input: unknown): Promise<HubSettingsView> => {
  const patch = v.parse(HubSettingsPatchSchema, input);
  const changes = Object.fromEntries(
    [...hubSettingNames, ...hubListNames, ...hubChoiceNames, ...hubToggleNames].flatMap((name) =>
      patch[name] === undefined ? [] : [[name, patch[name]]],
    ),
  ) as Changes;
  if (Object.keys(changes).length === 0) return findHubSettings();
  const written = writes.then(async () => write(changes));
  writes = written.catch(() => undefined);
  return viewOf(await written);
};
