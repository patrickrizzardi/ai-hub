import type {
  alwaysOnHubTools,
  claudeTools,
  HubToolName,
  libraryChangeHubTools,
  sshAccessHubTools,
  sshRequestHubTools,
} from '../../../../shared/validation/Claude';
import type { toolCategory } from '../../../../shared/validation/ToolCatalog';

export type Category = (typeof toolCategory)[number];

export type BuiltinName = (typeof claudeTools)[number];
type HubShortName = HubToolName extends infer Name
  ? Name extends `mcp__hub__${infer Short}`
    ? Short
    : never
  : never;

// A tool as a map line names it: a hub tool without the CLI prefix, a built-in tool as it is.
export type MapToolName = BuiltinName | HubShortName;

// Another tool an agent could mistake this one for. `notFor` says what job that is, and the tools
// that do it follow as `instead` (the map shows only those the run holds), or, when no tool does
// it, `insteadText` says what to do. The pair agrees in both directions: when this tool names
// another in `instead`, that tool names this one back (tool-map.test.ts). `onlyIfHeld` is for a
// job this tool can still do when no tool in `instead` is held (Bash searching files when the run
// has neither Grep nor Glob): the "not" is then dropped with the "(use …)", since it would bar the
// only way to do the job.
export type LookAlike =
  | { notFor: string; instead: ReadonlyArray<MapToolName>; onlyIfHeld?: true }
  | { notFor: string; insteadText: string };

export interface MapEntry {
  category: Category;
  // the map line's start, beginning "use for" (Hub Tool Text rule, map line)
  useFor: string;
  lookAlikes: ReadonlyArray<LookAlike>;
}

export interface PickerEntry extends MapEntry {
  label: string;
  description: string;
}

// The hub tools no one ticks on the Tools tab (see toolCatalog.ts).
export type UnpickedName =
  | (typeof alwaysOnHubTools)[number]
  | (typeof libraryChangeHubTools)[number]
  | (typeof sshAccessHubTools)[number]
  | (typeof sshRequestHubTools)[number];
