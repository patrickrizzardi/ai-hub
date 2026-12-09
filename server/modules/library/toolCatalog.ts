import type { HubToolName } from '../../../shared/validation/Claude';
import { toolCategory } from '../../../shared/validation/ToolCatalog';
import type { ToolCatalog, ToolGroup } from '../../../shared/validation/ToolCatalog';
import { BOARD_TOOLS } from './toolCatalogData/board';
import { BUILTIN_TOOLS } from './toolCatalogData/builtin';
import { GIT_TOOLS } from './toolCatalogData/git';
import { HUB_TOOLS } from './toolCatalogData/hub';
import { LIBRARY_TOOLS } from './toolCatalogData/library';
import { NOTE_TOOLS } from './toolCatalogData/notes';
import { OTHER_TOOLS } from './toolCatalogData/other';
import { PLANNING_TOOLS } from './toolCatalogData/planning';
import { SCHEDULER_TOOLS } from './toolCatalogData/scheduler';
import type {
  BuiltinName,
  Category,
  LookAlike,
  MapEntry,
  PickerEntry,
  UnpickedName,
} from './toolCatalogData/types';

export type { LookAlike, MapToolName } from './toolCatalogData/types';

/*
 * Every tool the hub offers, the SDK's (claudeTools) and its own (hubTools), mapped to a closed
 * category and to its line in the per-agent tool map (claude/toolGroups/toolMap.ts): what the tool
 * is for (`useFor`) and the tools an agent could mistake it for (`lookAlikes`). The tool
 * picker's catalog (shared/validation/ToolCatalog.ts) is the part of it an owner can tick: it adds
 * a friendly label (what the owner reads as the tool's name in the UI; the CLI name stays the
 * tool's identity everywhere else, the agent's stored tools and its prompt) and a one-line
 * description. Token costs are not part of the catalog.
 *
 * The two records below, put together from the files in toolCatalogData/ (one per group of tools), are exhaustive over the name lists, so adding a tool to
 * shared/validation/Claude.ts fails the build here until it has a category and a map line. A tool
 * in no picker group has no label and no description, because no one ticks it: the SSH tools
 * (sshAccessHubTools, sshRequestHubTools) come from the user's per-agent SSH access and the owner's
 * per-agent request switch, the library change tools (libraryChangeHubTools) from holding a library
 * write or delete tool, and the always-on hub tools (alwaysOnHubTools) are every agent's. They
 * still have map lines, since an agent holds them.
 */

const LABELS: Record<Category, string> = {
  files: 'File access',
  shell: 'Shell',
  web: 'Internet access',
  work: 'Planning and notebooks',
  notes: 'Agent notes',
  hub: 'Hub management',
  hubSuggestions: 'Hub suggestions',
  library: 'Library tools',
  board: 'Task board',
  planning: 'Planning',
  git: 'Git',
  services: 'Services',
  browser: 'Browser',
  scheduler: 'Scheduled jobs',
};

const BUILTIN: Record<BuiltinName, PickerEntry> = BUILTIN_TOOLS;

const CUSTOM: Record<Exclude<HubToolName, UnpickedName>, PickerEntry> &
  Record<UnpickedName, MapEntry> = {
  ...BOARD_TOOLS,
  ...PLANNING_TOOLS,
  ...SCHEDULER_TOOLS,
  ...HUB_TOOLS,
  ...LIBRARY_TOOLS,
  ...NOTE_TOOLS,
  ...GIT_TOOLS,
  ...OTHER_TOOLS,
};

const isPicked = (entry: MapEntry | PickerEntry): entry is PickerEntry => 'label' in entry;

const groupsOf = (
  source: ToolGroup['source'],
  tools: Record<string, MapEntry | PickerEntry>,
): Array<ToolGroup> =>
  toolCategory.flatMap((category) => {
    const names = Object.keys(tools)
      .filter((name) => {
        const entry = tools[name];
        return entry !== undefined && isPicked(entry) && entry.category === category;
      })
      .sort((a, b) => (a < b ? -1 : 1));
    return names.length === 0
      ? []
      : [
          {
            source,
            category,
            label: LABELS[category],
            tools: names.map((name) => {
              const entry = tools[name];
              return {
                name,
                label: entry !== undefined && isPicked(entry) ? entry.label : name,
                description: entry !== undefined && isPicked(entry) ? entry.description : '',
              };
            }),
          },
        ];
  });

// Built-in first, then custom; each in category order. A category with no tool has no group.
export const toolCatalog = (): ToolCatalog => ({
  groups: [...groupsOf('builtin', BUILTIN), ...groupsOf('custom', CUSTOM)],
});

// One tool's place in the tool map: `name` is the CLI name (`mcp__hub__git_diff`, `Bash`).
export interface ToolMapEntry {
  name: string;
  category: Category;
  categoryLabel: string;
  useFor: string;
  lookAlikes: ReadonlyArray<LookAlike>;
}

// Every tool of the hub and the SDK with its map line data, built-in tools first, then the hub's in
// the order of their records. O(tools) time and memory.
export const toolMapEntries = (): Array<ToolMapEntry> =>
  Object.entries<MapEntry>({ ...BUILTIN, ...CUSTOM }).map(([name, entry]) => ({
    name,
    category: entry.category,
    categoryLabel: LABELS[entry.category],
    useFor: entry.useFor,
    lookAlikes: entry.lookAlikes,
  }));
