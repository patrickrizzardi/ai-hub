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

export const toolCatalog = (): ToolCatalog => ({
  groups: [...groupsOf('builtin', BUILTIN), ...groupsOf('custom', CUSTOM)],
});

export interface ToolMapEntry {
  name: string;
  category: Category;
  categoryLabel: string;
  useFor: string;
  lookAlikes: ReadonlyArray<LookAlike>;
}

export const toolMapEntries = (): Array<ToolMapEntry> =>
  Object.entries<MapEntry>({ ...BUILTIN, ...CUSTOM }).map(([name, entry]) => ({
    name,
    category: entry.category,
    categoryLabel: LABELS[entry.category],
    useFor: entry.useFor,
    lookAlikes: entry.lookAlikes,
  }));
