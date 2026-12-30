import type {
  PickerAgent,
  PickerCap,
  PickerCapChange,
  RuleEffect,
  UsagePicker,
} from '@shared/validation/UsagePicker';
import type { UsageRange } from '@shared/validation/UsageStats';

import type { AgentInfos } from './agentInfos';
import { agentChips } from './agentInfos';
import type { BarColumn, BarMarker } from './bars';
import { bucketAxis, bucketTitle } from './buckets';
import { dayDateTime, formatCount, formatMs, formatRate } from './format';
import type { Chip, DataColumn } from './tableColumns';
import { figureColumns } from './tableColumns';

export const rangeStatement = (range: UsageRange, timeZone: string): string => {
  const { name, from, to } = range;
  if (name === 'all' || from === null) {
    return 'All time covers every call there has been.';
  }
  if (name === 'today') {
    return `Today runs from ${dayDateTime(from, timeZone)}.`;
  }
  return name === 'week'
    ? `This week runs from ${dayDateTime(from, timeZone)} until now.`
    : `Last week ran from ${dayDateTime(from, timeZone)} to ${dayDateTime(to, timeZone)}.`;
};

export const capRates = (caps: ReadonlyArray<PickerCap>): string =>
  caps.map((cap) => `${formatMs(cap.timeoutMs)} cap: ${formatRate(cap.timeoutRate)}`).join(', ');

const capPath = (changes: ReadonlyArray<PickerCapChange>): string =>
  changes.reduce((text, change, index) => {
    const before = changes[index - 1];
    if (before !== undefined && before.toMs === change.fromMs) {
      return `${text} → ${formatMs(change.toMs)}`;
    }
    return `${text}${index > 0 ? ', ' : ''}${formatMs(change.fromMs)} → ${formatMs(change.toMs)}`;
  }, '');

export const capMarkers = (
  changes: ReadonlyArray<PickerCapChange>,
  buckets: number,
): Array<BarMarker> => {
  const byBucket = new Map<number, Array<PickerCapChange>>();
  for (const change of changes) {
    if (Number.isInteger(change.bucket) && change.bucket >= 0 && change.bucket < buckets) {
      byBucket.set(change.bucket, [...(byBucket.get(change.bucket) ?? []), change]);
    }
  }
  return [...byBucket.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, list]) => ({ index, label: `Cap ${capPath(list)}` }));
};

const callsWord = (count: number): string =>
  `${formatCount(count)} ${count === 1 ? 'call' : 'calls'}`;

export const pickerColumns = (data: UsagePicker, timeZone: string): Array<BarColumn> => {
  const markers = capMarkers(data.capChanges, data.buckets.length);
  return data.buckets.map((bucket, index) => {
    const total = bucket.answered + bucket.timedOut + bucket.errored;
    const held = [
      ['answered', bucket.answered],
      ['timed out', bucket.timedOut],
      ['errored', bucket.errored],
    ].filter(([, count]) => count !== 0);
    const marker = markers.find((one) => one.index === index);
    return {
      key: bucket.from,
      axis: bucketAxis(data.size, bucket.from, timeZone),
      tip: `${bucketTitle(data.size, bucket.from, timeZone)}: ${callsWord(total)}${
        held.length > 1 ? ` (${held.map(([name, count]) => `${name} ${count}`).join(', ')})` : ''
      }${marker === undefined ? '' : `; ${marker.label}`}`,
      parts: [
        { key: 'answered', colour: 'bg-acc-deep', value: bucket.answered },
        { key: 'timed out', colour: 'bg-warn', value: bucket.timedOut },
        { key: 'errored', colour: 'bg-crit', value: bucket.errored },
      ],
    };
  });
};

export const pickerLegend = [
  { key: 'answered', label: 'answered', colour: 'bg-acc-deep' },
  { key: 'timed out', label: 'timed out', colour: 'bg-warn' },
  { key: 'errored', label: 'errored', colour: 'bg-crit' },
] as const;

export const FOCUSABLE_BUCKETS = 14;

export const DELETED_AGENT_KEY = 'deleted';
export const DELETED_AGENT_NAME = 'Deleted agents';

export interface PickerAgentRow extends PickerAgent {
  readonly key: string;
  readonly label: string;
}

export const agentRows = (data: UsagePicker): Array<PickerAgentRow> =>
  data.agents.map((agent) => ({
    ...agent,
    key: agent.id === null ? DELETED_AGENT_KEY : String(agent.id),
    label: agent.name ?? (agent.id === null ? DELETED_AGENT_NAME : `Agent ${agent.id}`),
  }));

const estimate = 'The SDK’s estimate from a price table bundled with it, not a bill';

export const agentColumns: ReadonlyArray<DataColumn<PickerAgentRow>> = [
  { key: 'name', label: 'Agent', format: 'text', value: (row) => row.label },
  { key: 'calls', label: 'Calls', format: 'count', value: (row) => row.calls },
  {
    key: 'answered',
    label: 'Answered',
    format: 'count',
    defaultOn: false,
    value: (row) => row.answered,
  },
  { key: 'timedOut', label: 'Timed out', format: 'count', value: (row) => row.timedOut },
  { key: 'errored', label: 'Errored', format: 'count', value: (row) => row.errored },
  {
    key: 'timeoutRate',
    label: 'Timeout rate',
    format: 'rate',
    tip: 'Calls that hit the cap in force, over all its calls',
    value: (row) => row.timeoutRate,
  },
  ...figureColumns<PickerAgentRow>({
    key: 'latency',
    name: 'Latency',
    spread: (row) => row.latencyMs,
    format: 'ms',
    on: ['avg', 'p95'],
    tip: 'every call, timeouts included',
  }),
  ...figureColumns<PickerAgentRow>({
    key: 'tokens',
    name: 'Tokens',
    spread: (row) => row.tokens,
    total: (row) => (row.tokens === null ? null : Math.round(row.tokens.avg * row.answered)),
    format: 'tokens',
    on: ['avg'],
    tip: 'per answered call: input, cache write, cache read and output',
  }),
  {
    key: 'picksPerCall',
    label: 'Picks/call',
    menuLabel: 'Picks per call',
    format: 'n2',
    tip: 'Rules picked per answered call',
    value: (row) => row.picksPerCall,
  },
  {
    key: 'pickedNone',
    label: 'Picked none',
    format: 'rate',
    tip: 'Share of answered calls that picked no rule',
    value: (row) => row.pickedNone,
  },
  {
    key: 'rulesOffered',
    label: 'Rules offered',
    format: 'count',
    tip: 'The agent’s relevance rules as it carries them now, offered on every call',
    value: (row) => row.rulesOffered,
  },
  {
    key: 'offeredPerCall',
    label: 'Offered/call',
    menuLabel: 'Rules offered per call',
    format: 'n1',
    defaultOn: false,
    tip: 'The rules its calls were actually offered, averaged over its calls; it differs from Rules offered when its rules changed in the range',
    value: (row) => row.offeredPerCall,
  },
  {
    key: 'usd',
    label: 'Est. $',
    menuLabel: 'Estimated dollars',
    format: 'usd',
    muted: true,
    tip: estimate,
    value: (row) => row.estimatedUsd,
  },
];

export const pickerAgentChips = (agents: AgentInfos): Array<Chip<PickerAgentRow>> =>
  agentChips<PickerAgentRow>(agents).filter((chip) => chip.id !== 'haiku');

export interface RuleRow extends RuleEffect {
  readonly key: string;
}

export const ruleRows = (data: UsagePicker): Array<RuleRow> =>
  data.rules.map((rule) => ({ ...rule, key: String(rule.id) }));

interface TriggerInfo {
  readonly label: string;
  readonly tone: 'accent' | 'neutral' | 'warn';
  readonly tip: string;
}

export const triggers: Readonly<Record<RuleEffect['trigger'], TriggerInfo>> = {
  ALWAYS: {
    label: 'Always',
    tone: 'accent',
    tip: 'In the prompt from the start of every session of the agents that carry it',
  },
  GLOB: { label: 'Glob', tone: 'neutral', tip: 'Sent once a session touches a matching file' },
  RELEVANCE: {
    label: 'Relevance',
    tone: 'warn',
    tip: 'Sent with a message the picker judges it applies to, once per session',
  },
};

export const ruleColumns: ReadonlyArray<DataColumn<RuleRow>> = [
  { key: 'name', label: 'Rule', format: 'text', value: (row) => row.name },
  {
    key: 'trigger',
    label: 'Trigger',
    format: 'text',
    defaultOn: false,
    value: (row) => triggers[row.trigger].label,
  },
  {
    key: 'tokens',
    label: 'Tokens each',
    format: 'count',
    tip: 'The rule as it is sent; blank until the hub has measured it',
    value: (row) => row.tokens,
  },
  {
    key: 'agents',
    label: 'Agents',
    format: 'count',
    tip: 'Agents that carry it now',
    value: (row) => row.agents,
  },
  {
    key: 'picked',
    label: 'Picked',
    format: 'count',
    tip: 'Picker calls that picked it',
    value: (row) => row.picked,
  },
  {
    key: 'alreadySent',
    label: 'Already sent',
    format: 'count',
    tip: 'Picks for a session that already had it, so nothing was sent again',
    value: (row) => row.alreadySent,
  },
  {
    key: 'injected',
    label: 'Injected',
    format: 'count',
    tip: 'Sessions it was sent into',
    value: (row) => row.injected,
  },
  {
    key: 'sessions',
    label: 'Sessions',
    format: 'count',
    defaultOn: false,
    tip: 'Sessions it reached; for an Always rule, every session of the agents that carry it',
    value: (row) => row.sessions,
  },
  {
    key: 'tokensAdded',
    label: 'Tokens added',
    format: 'tokens',
    tip: 'Its tokens times the sessions it reached; after a session’s first request they are mostly cache reads',
    value: (row) => row.tokensAdded,
  },
];

export const ruleChips = (neverPicked: ReadonlyArray<number>): Array<Chip<RuleRow>> => [
  { id: 'all', label: 'All' },
  { id: 'relevance', label: 'Relevance', keeps: (row) => row.trigger === 'RELEVANCE' },
  { id: 'glob', label: 'Glob', keeps: (row) => row.trigger === 'GLOB' },
  { id: 'always', label: 'Always', keeps: (row) => row.trigger === 'ALWAYS' },
  {
    id: 'never',
    label: 'Never picked',
    tip: 'Relevance rules the picker did not pick once in this range',
    keeps: (row) => neverPicked.includes(row.id),
  },
];

export const rulesOfIds = (
  rules: ReadonlyArray<RuleRow>,
  ids: ReadonlyArray<number>,
): Array<RuleRow> =>
  ids.flatMap((id) => {
    const rule = rules.find((one) => one.id === id);
    return rule === undefined ? [] : [rule];
  });

export const carriedByWords = (rule: RuleEffect): string =>
  rule.carriedBy.length === 0
    ? 'No agent carries it now.'
    : rule.carriedBy.map((one) => one.name).join(', ');

export const neverPickedWords = (rule: RuleEffect): string =>
  `${
    rule.carriedBy.length === 0
      ? 'No agent carries it now.'
      : `Offered to ${rule.carriedBy.map((one) => one.name).join(', ')}.`
  } Its description may not say when it applies.`;

export const alwaysWords = (rule: RuleEffect): string =>
  `${rule.tokens === null ? 'Not measured yet' : `${formatCount(rule.tokens)} in each`} of ${formatCount(rule.sessions)} ${
    rule.sessions === 1 ? 'session' : 'sessions'
  }, ${formatCount(rule.agents)} ${rule.agents === 1 ? 'agent' : 'agents'}`;

export const rulesTips = {
  calls: 'One call per message to an agent with relevance rules',
  timedOut: 'Calls that hit the cap in force; the message went with no rules picked',
  latency: 'Average over every call, timeouts included (they wait the full cap)',
  picks: 'Rules picked per answered call, and the share of answered calls that picked none',
} as const;

export const ruleSub =
  'How often each rule reaches an agent and what it adds. Picked counts the picker’s choices; injected counts the sessions it was sent into, once each. A picker call records how many rules it was offered, not which, so a rule’s own pick rate and the times it was offered are not shown. Who carries a rule and its trigger are as they are now.';

export const rulesAbout: ReadonlyArray<string> = [
  'The picker’s calls are its own records: outcome, the cap in force, latency, tokens, the SDK’s estimated dollars, how many rules it was offered and which it picked. Injections are each session’s record of the rules sent into it, relevance and glob rules alike. Rule sizes are the rules’ own token counts.',
  'A call records how many rules it was offered, not which, so a rule’s own pick rate and the times it was offered are not shown. The agents that carry a rule and its trigger are as of now: the Library keeps no history of who carried it on the day of a call.',
  'Estimated dollars are the SDK’s estimate from a price table bundled with it, not a bill. Tokens are the hard numbers.',
  'The figures are yours, not one Claude account’s, so the account switch does not change them. Weeks run from Monday 00:00 in your time zone.',
];
