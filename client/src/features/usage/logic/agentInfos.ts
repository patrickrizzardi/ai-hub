import type { AgentUsageRow } from '@shared/validation/UsageStats';

import type { Chip } from './tableColumns';

/*
 * What a tab's per-agent table knows of an agent beyond its name (docs/mockups/usage.html,
 * `agentChips` and `nameCell`): its model and effort, and whether it reviews. A tab's own rows carry
 * none of it, so it comes from the Agents lens's rows, the same cache entry Spend reads. Until they
 * are read a table offers no chip that needs them.
 */

/** The key and name of the row that holds what sessions with no agent did, on any tab that has one. */
export const NO_AGENT_KEY = 'no-agent';
export const NO_AGENT_NAME = 'No agent';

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

/**
 * Every agent in the Library, by key (the agent's id), for a tab that covers the user and not one
 * account: the Agents lens only lists the agents that ran on one account in the range. An agent
 * counts as a reviewer when it is set up as a verifier (it has a verifier lens).
 */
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

/** The models of an Agents lens answer, by the agent's name, for rows that name their agents rather than hold their ids. */
export const agentModelsByName = (
  rows: ReadonlyArray<AgentUsageRow>,
): ReadonlyMap<string, AgentUsageRow['model']> => new Map(rows.map((row) => [row.name, row.model]));

/** A row's agent info by its key, null until the Agents lens has been read. */
export type AgentInfos = ReadonlyMap<string, AgentInfo> | null;

const models = ['opus', 'sonnet', 'haiku', 'fable'] as const;

type Model = (typeof models)[number];

const modelLabels: Readonly<Record<Model, string>> = {
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  fable: 'Fable',
};

/**
 * One chip for each model (Fable only once something runs on it): a row stays when `modelsOf` names
 * the model. `present` is every model that runs, for the Fable test.
 */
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
    ...modelChips<Row>(
      [...agents.values()].map((info) => info.model),
      (row) => {
        const info = infoOf(row);
        return info === undefined ? [] : [info.model];
      },
    ),
  ];
};
