import type { AgentUsageRow } from '@shared/validation/UsageStats';

import type { Chip } from './tableColumns';

export const NO_AGENT_KEY = 'no-agent';
export const NO_AGENT_NAME = 'No agent';

export interface AgentInfo {
  readonly model: AgentUsageRow['model'];
  readonly effort: AgentUsageRow['effort'];
  readonly reviewer: boolean;
}

export const agentInfosOf = (rows: ReadonlyArray<AgentUsageRow>): ReadonlyMap<string, AgentInfo> =>
  new Map(
    rows.map((row) => [
      row.key,
      { model: row.model, effort: row.effort, reviewer: row.reviewer !== null },
    ]),
  );

export const agentInfosOfLibrary = (
  agents: ReadonlyArray<{
    readonly id: number;
    readonly defaultModel: AgentInfo['model'];
    readonly defaultEffort: AgentInfo['effort'];
    readonly verifierLens: string | null;
  }>,
): ReadonlyMap<string, AgentInfo> =>
  new Map(
    agents.map((agent) => [
      String(agent.id),
      {
        model: agent.defaultModel,
        effort: agent.defaultEffort,
        reviewer: agent.verifierLens !== null,
      },
    ]),
  );

export const agentModelsByName = (
  rows: ReadonlyArray<AgentUsageRow>,
): ReadonlyMap<string, AgentUsageRow['model']> => new Map(rows.map((row) => [row.name, row.model]));

export type AgentInfos = ReadonlyMap<string, AgentInfo> | null;

const models = ['opus', 'sonnet', 'haiku', 'fable'] as const;

type Model = (typeof models)[number];

const modelLabels: Readonly<Record<Model, string>> = {
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  fable: 'Fable',
};

export const modelChips = <Row>(
  present: ReadonlyArray<Model>,
  modelsOf: (row: Row) => ReadonlyArray<Model>,
): Array<Chip<Row>> =>
  models
    .filter((model) => model !== 'fable' || present.includes('fable'))
    .map((model): Chip<Row> => ({
      id: model,
      label: modelLabels[model],
      keeps: (row) => modelsOf(row).includes(model),
    }));

export const agentChips = <Row extends { readonly key: string }>(
  agents: AgentInfos,
): Array<Chip<Row>> => {
  const all: Chip<Row> = { id: 'all', label: 'All' };
  if (agents === null) {
    return [all];
  }
  const infoOf = (row: Row): AgentInfo | undefined => agents.get(row.key);
  return [
    all,
    {
      id: 'reviewers',
      label: 'Reviewers and verifiers',
      tip: 'Only the agents that review work and report findings',
      keeps: (row) => infoOf(row)?.reviewer === true,
    },
    ...modelChips<Row>(
      [...agents.values()].map((info) => info.model),
      (row) => {
        const info = infoOf(row);
        return info === undefined ? [] : [info.model];
      },
    ),
  ];
};
