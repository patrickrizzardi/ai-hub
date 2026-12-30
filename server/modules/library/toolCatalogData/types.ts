import type {
  alwaysOnHubTools,
  claudeTools,
  HubToolName,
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

export type MapToolName = BuiltinName | HubShortName;

export type LookAlike =
  | { notFor: string; instead: ReadonlyArray<MapToolName>; onlyIfHeld?: true }
  | { notFor: string; insteadText: string };

export interface MapEntry {
  category: Category;
  useFor: string;
  lookAlikes: ReadonlyArray<LookAlike>;
}

export interface PickerEntry extends MapEntry {
  label: string;
  description: string;
}

export type UnpickedName =
  | (typeof alwaysOnHubTools)[number]
  | (typeof sshAccessHubTools)[number]
  | (typeof sshRequestHubTools)[number];
