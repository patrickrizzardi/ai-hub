import type { AgentUsageRow } from '@shared/validation/UsageStats';
import type {
  ContextBand,
  EfficiencyAlarm,
  EfficiencyMiss,
  EfficiencyRow,
  EfficiencyView,
  MissReason,
  UsageEfficiency,
} from '@shared/validation/UsageTabs';

import type { Chip, DataColumn } from './tableColumns';
import { figureColumns } from './tableColumns';

/*
 * The Efficiency tab's tables and panels (docs/mockups/usage.html, `tabEfficiency`), as data: the
 * columns of the per-agent and per-model table and of the cache misses by reason, the filter chips,
 * the words for each miss reason and context band, and the split of wall time. Every figure is the
 * server's (shared/validation/UsageTabs.ts, `UsageEfficiencySchema`); where the mockup's tooltip
 * described a figure differently from the server's definition, the text here follows the server.
 */

/** What an agent is, beyond its name, for the chips and the model chip: read from the Agents lens. */
export interface AgentInfo {
  readonly model: AgentUsageRow['model'];
  readonly effort: AgentUsageRow['effort'];
  readonly reviewer: boolean;
}

/** The agents of an Agents lens answer, by key. */
export const agentInfosOf = (rows: ReadonlyArray<AgentUsageRow>): ReadonlyMap<string, AgentInfo> =>
  new Map(
    rows.map((row) => [
      row.key,
      { model: row.model, effort: row.effort, reviewer: row.reviewer !== null },
    ]),
  );

/** A row's agent info by its key (the agent's id), null until the Agents lens has been read. */
export type AgentInfos = ReadonlyMap<string, AgentInfo> | null;

const apiTip =
  'API time against wall time. The rest is time in tools and other waiting. Requests made side by side add up, so it can pass 100%';

/** The columns of the per-agent and the per-model table, in the mockup's order. */
export const efficiencyColumns = (view: EfficiencyView): Array<DataColumn<EfficiencyRow>> => [
  {
    key: 'name',
    label: view === 'model' ? 'Model' : 'Agent',
    format: 'text',
    value: (row) => row.name,
  },
  { key: 'runs', label: 'Runs', format: 'count', value: (row) => row.runs },
  {
    key: 'tokens',
    label: 'Tokens',
    format: 'tokens',
    defaultOn: false,
    value: (row) => row.tokens,
  },
  {
    key: 'hit',
    label: 'Cache hit',
    format: 'rate',
    group: 'Cache',
    tip: 'Cache reads over input, cache reads and cache writes',
    value: (row) => row.cacheHit,
  },
  {
    key: 'reads',
    label: 'Reads',
    menuLabel: 'Cache reads',
    format: 'tokens',
    group: 'Cache',
    defaultOn: false,
    value: (row) => row.cacheRead,
  },
  {
    key: 'writes5m',
    label: 'Writes 5m',
    menuLabel: 'Cache writes, 5 minute',
    format: 'tokens',
    group: 'Cache',
    tip: 'Cache written to live 5 minutes',
    value: (row) => row.cacheWrite5m,
  },
  {
    key: 'writes1h',
    label: 'Writes 1h',
    menuLabel: 'Cache writes, 1 hour',
    format: 'tokens',
    group: 'Cache',
    tip: 'Cache written to live 1 hour',
    value: (row) => row.cacheWrite1h,
  },
  {
    key: 'misses',
    label: 'Misses',
    menuLabel: 'Unexpected misses',
    format: 'count',
    group: 'Cache',
    tip: 'Requests that missed the cache with no reason the hub knows of',
    value: (row) => row.misses,
  },
  {
    key: 'missTokens',
    label: 'Miss cost',
    menuLabel: 'Tokens the unexpected misses wrote again',
    format: 'tokens',
    group: 'Cache',
    value: (row) => row.missTokens,
  },
  ...figureColumns<EfficiencyRow>({
    key: 'tpr',
    name: 'Tokens/request',
    spread: (row) => row.tokensPerRequest,
    format: 'tokens',
    on: ['avg'],
    tip: 'tokens of one API request (input, output, cache reads and cache writes), taken per run',
  }),
  ...figureColumns<EfficiencyRow>({
    key: 'requests',
    name: 'Requests/run',
    totalLabel: 'Requests',
    spread: (row) => row.requests.perRun,
    total: (row) => row.requests.total,
    format: 'count',
    on: ['avg'],
    tip: 'API requests in one run (total: every request)',
  }),
  ...figureColumns<EfficiencyRow>({
    key: 'turns',
    name: 'Turns/run',
    totalLabel: 'Turns',
    spread: (row) => row.turns.perRun,
    total: (row) => row.turns.total,
    format: 'count',
    on: [],
    tip: 'turns the result reported (numTurns); requests a retry repeated are not turns',
  }),
  {
    key: 'thinking',
    label: 'Thinking',
    menuLabel: 'Thinking share of output',
    format: 'rate',
    tip: 'Thinking tokens over output tokens; thinking is part of output',
    value: (row) => row.thinkingShare,
  },
  {
    key: 'api',
    label: 'On the API',
    menuLabel: 'API time over wall time',
    format: 'rate',
    tip: apiTip,
    value: (row) => row.apiShare,
  },
  {
    key: 'offApi',
    label: 'Not on the API',
    format: 'secs',
    defaultOn: false,
    tip: 'Wall time minus API time: In tools and Other waiting together',
    value: (row) => row.offApiSecs,
  },
  {
    key: 'tools',
    label: 'In tools',
    format: 'secs',
    tip: 'The time at least one of the agent’s tools was running, from each call to its result, with calls that overlap counted once. It includes any wait for your approval of a call.',
    value: (row) => row.toolSecs,
  },
  {
    key: 'other',
    label: 'Other waiting',
    format: 'secs',
    tip: 'Not on the API, less In tools: the hub’s own handling and the time between steps',
    value: (row) => row.otherWaitSecs,
  },
  ...figureColumns<EfficiencyRow>({
    key: 'ttft',
    name: 'First token',
    spread: (row) => row.firstTokenMs,
    format: 'ms',
    on: ['median', 'p95'],
    tip: 'time to the first token of a result',
  }),
  ...figureColumns<EfficiencyRow>({
    key: 'ctx',
    name: 'Context',
    spread: (row) => row.context,
    format: 'rate',
    on: ['p95'],
    tip: 'how full the session’s context was after its latest response, of its context window',
  }),
  {
    key: 'nudged',
    label: 'Nudged',
    format: 'count',
    tip: 'Runs whose session the hub nudged to hand over as its context filled',
    value: (row) => row.nudged,
  },
  {
    key: 'web',
    label: 'Web searches',
    format: 'count',
    defaultOn: false,
    value: (row) => row.webSearches,
  },
];

/** The words for each reason a request wrote the cache again, from the hub's detector. */
export const missReasonInfo: Readonly<Record<MissReason, { name: string; what: string }>> = {
  firstRequest: {
    name: 'First request',
    what: 'A session’s first request has nothing cached yet',
  },
  modelChanged: { name: 'Model changed', what: 'The previous request ran on another model' },
  cacheExpired: {
    name: 'Cache expired',
    what: 'Longer since the previous request than its cache lives (1 hour, or 5 minutes)',
  },
  cliChanged: {
    name: 'CLI changed',
    what: 'The Claude CLI version changed since the previous request',
  },
  compacted: {
    name: 'Compacted',
    what: 'The CLI compacted the conversation since the previous request',
  },
  unexplained: {
    name: 'Unexplained',
    what: 'Above the cache-miss threshold with none of the reasons above',
  },
};

/** The columns of the cache misses by reason (the key of a row is its reason). */
export const missColumns: Array<DataColumn<EfficiencyMiss>> = [
  { key: 'name', label: 'Reason', format: 'text', value: (row) => missReasonInfo[row.reason].name },
  {
    key: 'what',
    label: 'What it means',
    format: 'text',
    wide: true,
    value: (row) => missReasonInfo[row.reason].what,
  },
  { key: 'requests', label: 'Requests', format: 'count', value: (row) => row.requests },
  { key: 'tokens', label: 'Tokens written again', format: 'tokens', value: (row) => row.tokens },
  { key: 'perMiss', label: 'Per miss', format: 'tokens', value: (row) => row.perMiss },
  { key: 'share', label: 'Of cache writes', format: 'rate', value: (row) => row.share },
  {
    key: 'mostFrom',
    label: 'Most from',
    format: 'text',
    value: (row) => row.mostFrom?.name ?? null,
  },
];

const models = ['opus', 'sonnet', 'haiku', 'fable'] as const;

const modelLabels: Readonly<Record<(typeof models)[number], string>> = {
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  fable: 'Fable',
};

/**
 * The per-agent table's chips: everything, the reviewers, one model (Fable only once an agent runs
 * on it), and the agents with unexpected misses. The reviewer and model chips need the Agents lens's
 * rows (`agents`); until they are read the table offers the first and last only. The per-model
 * table has no chips.
 */
export const efficiencyChips = (
  view: EfficiencyView,
  agents: AgentInfos,
): Array<Chip<EfficiencyRow>> => {
  const all: Chip<EfficiencyRow> = { id: 'all', label: 'All' };
  if (view === 'model') {
    return [all];
  }
  const infoOf = (row: EfficiencyRow): AgentInfo | undefined => agents?.get(row.key);
  const known: Array<Chip<EfficiencyRow>> =
    agents === null
      ? []
      : [
          {
            id: 'reviewers',
            label: 'Reviewers and verifiers',
            tip: 'Only the agents that review work and report findings',
            keeps: (row) => infoOf(row)?.reviewer === true,
          },
          ...models
            .filter(
              (model) =>
                model !== 'fable' || [...agents.values()].some((info) => info.model === 'fable'),
            )
            .map((model): Chip<EfficiencyRow> => ({
              id: model,
              label: modelLabels[model],
              keeps: (row) => infoOf(row)?.model === model,
            })),
        ];
  return [
    all,
    ...known,
    { id: 'misses', label: 'With unexpected misses', keeps: (row) => row.misses > 0 },
  ];
};

/** The row's unexpected misses (the newest the server lists): its agent's, or its model's. */
export const alarmsOf = (
  view: EfficiencyView,
  row: EfficiencyRow,
  alarms: ReadonlyArray<EfficiencyAlarm>,
): Array<EfficiencyAlarm> =>
  alarms.filter((alarm) =>
    view === 'agent'
      ? alarm.agentId !== null && String(alarm.agentId) === row.key
      : alarm.model === row.key,
  );

/** Where a request happened: the card and its round, else the chat. */
export const alarmWhere = (alarm: EfficiencyAlarm): string => {
  const { task, round, chat } = alarm.place;
  if (task === null) {
    return chat.title ?? 'Untitled chat';
  }
  return round === null ? task.title : `${task.title}, round ${round}`;
};

/** The reasons a row's requests missed for, with their counts, in the detector's order; none at 0. */
export const expectedMisses = (
  row: EfficiencyRow,
): Array<{ readonly reason: MissReason; readonly name: string; readonly requests: number }> =>
  (Object.keys(missReasonInfo) as Array<MissReason>).flatMap((reason) => {
    const requests = reason === 'unexplained' ? 0 : (row.expected[reason] ?? 0);
    return requests > 0 ? [{ reason, name: missReasonInfo[reason].name, requests }] : [];
  });

export type WallPart = 'api' | 'tools' | 'other';

export interface WallSlice {
  readonly part: WallPart;
  readonly label: string;
  readonly secs: number;
  /** Its share of the three parts together (0 to 1). */
  readonly share: number;
}

/**
 * Where wall time went: on the API, in tools, and what is left (never below 0). The API time of
 * requests made side by side adds up and can pass the wall time, so the shares are over the three
 * parts together and always fill the bar. Empty when nothing ran.
 */
export const wallSlices = (time: UsageEfficiency['time']): Array<WallSlice> => {
  const parts: Array<[WallPart, string, number]> = [
    ['api', 'On the API', time.apiSecs],
    ['tools', 'In tools', time.toolSecs],
    ['other', 'Other waiting', Math.max(0, time.secs - time.apiSecs - time.toolSecs)],
  ];
  const sum = parts.reduce((held, [, , secs]) => held + secs, 0);
  if (time.secs <= 0 || sum <= 0) {
    return [];
  }
  return parts.map(([part, label, secs]) => ({ part, label, secs, share: secs / sum }));
};

export const contextBandLabels: Readonly<Record<ContextBand, string>> = {
  under25: 'Under 25%',
  '25to50': '25 to 50%',
  '50to75': '50 to 75%',
  '75to85': '75 to 85%',
  '85up': '85% and over',
};

/** What the tab says about where its figures come from (the side panel with nothing picked). */
export const efficiencyAbout: ReadonlyArray<string> = [
  'Cache figures come from each API request of a session (sessionRequests): its cache reads, its 5 minute and 1 hour cache writes, and the cache-miss detector’s verdict. Time, first token, turns, thinking and web searches come from each result’s usage row. Requests of the CLI’s own sub-agents inside a session are not recorded, so request figures cover main conversations only.',
  '“Not on the API” is wall time less API time, in two parts. “In tools” is the time at least one tool was running, from each call to its result, with calls that overlap counted once; the Tools tab’s Time in tools is the same figure. “Other waiting” is what is left: the hub’s own handling and the time between steps.',
];

export const efficiencyNote = 'Time in tools includes any wait for your approval of a call.';

export const efficiencyTips = {
  cacheHit: 'Cache reads over input, cache reads and cache writes',
  misses:
    'Requests that missed the cache with no reason the hub knows of (missAlarm), and the tokens they wrote again',
  api: apiTip,
  firstToken: 'Time to the first token of a result',
  wall: 'Wall time of every run in the range, split three ways. The API time of requests made side by side adds up, so each part is shown as its share of the three together',
  context: 'How full each session’s context was after its latest response, of its context window',
} as const;
