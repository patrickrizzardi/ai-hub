import type { AgentUsageRow } from '@shared/validation/UsageStats';

import type { Chip } from './tableColumns';

/*
 * What a tab's per-agent table knows of an agent beyond its name (docs/mockups/usage.html,
 * `agentChips` and `nameCell`): its model and effort, and whether it reviews. A tab's own rows carry
 * none of it, so it comes from the Agents lens's rows, the same cache entry Spend reads. Until they
 * are read a table offers no chip that needs them.
 */

export interface AgentInfo {
  readonly model: AgentUsageRow['model'];
  readonly effort: AgentUsageRow['effort'];
  readonly reviewer: boolean;
}

/** The agents of an Agents lens answer, by key (the agent's id). */
export const agentInfosOf = (rows: ReadonlyArray<AgentUsageRow>): ReadonlyMap<string, AgentInfo> =>
  new Map(
    rows.map((row) => [
      row.key,
      { model: row.model, effort: row.effort, reviewer: row.reviewer !== null },
    ]),
  );

/** A row's agent info by its key, null until the Agents lens has been read. */
export type AgentInfos = ReadonlyMap<string, AgentInfo> | null;

const models = ['opus', 'sonnet', 'haiku', 'fable'] as const;

const modelLabels: Readonly<Record<(typeof models)[number], string>> = {
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  fable: 'Fable',
};

/**
 * The chips every per-agent table starts with: All, the reviewers and verifiers, and one for each
 * model (Fable only once an agent runs on it). The reviewer and model chips need the Agents lens's
 * rows; until they are read only All is offered. A row's key is its agent's id.
 */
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
    ...models
      .filter(
        (model) => model !== 'fable' || [...agents.values()].some((info) => info.model === 'fable'),
      )
      .map((model): Chip<Row> => ({
        id: model,
        label: modelLabels[model],
        keeps: (row) => infoOf(row)?.model === model,
      })),
  ];
};
