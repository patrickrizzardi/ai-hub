import type {
  HubChoiceName,
  HubListName,
  HubSettingName,
  HubToggleName,
} from '@shared/validation/HubSettings';
import { hubListSpecs, hubSettingSpecs } from '@shared/validation/HubSettings';

import type { ApiError } from '../../library/api/http';

/*
 * What each setting is called and what it does, written for the owner. The meanings follow the
 * comments in shared/validation/HubSettings.ts; the bounds and built-in defaults are read from
 * there, never copied.
 */

export interface SettingText {
  readonly label: string;
  readonly description: string;
  /** What the number counts, after the editor's field. */
  readonly unit: string;
  /** The editor's field label, for a field that says what the number is. */
  readonly fieldLabel: string;
  /** What Off does, for a setting whose spec allows 0: "Off saves 0, so …". */
  readonly offPhrase?: string;
}

export const settingTexts: Readonly<Record<HubSettingName, SettingText>> = {
  maxRunningSessions: {
    label: 'Running sessions at once',
    description:
      'How many of your sessions may run at the same time. A dispatch that would start one more is refused until a run finishes.',
    unit: 'sessions',
    fieldLabel: 'New value',
  },
  waitTimeoutSeconds: {
    label: 'Longest tool wait',
    description:
      'The longest one hub tool call may take. A wait on other agents, or a question to one, returns 3 seconds before this.',
    unit: 'seconds',
    fieldLabel: 'New value',
  },
  runNudgeSeconds: {
    label: 'Nudge a long run',
    description:
      'After a run has been active this long, the hub asks the agent once to finish its step and report. Time spent waiting on other agents does not count.',
    unit: 'seconds',
    fieldLabel: 'Nudge after',
    offPhrase: 'Off saves 0, so a long run is never nudged',
  },
  contextNudgeEveryTokens: {
    label: 'Then every',
    description:
      'After the last size above, keep reminding every this many tokens. 0 stops after the last one.',
    unit: 'tokens',
    fieldLabel: 'Remind every',
    offPhrase: 'Off saves 0, so reminders stop after the last size',
  },
  stallSeconds: {
    label: 'Stop a stalled run',
    description:
      'How long a run may send nothing, with no tool call open, before the hub stops it.',
    unit: 'seconds',
    fieldLabel: 'Stop after',
    offPhrase: 'Off saves 0, so a quiet run is never stopped',
  },
  maxTurns: {
    label: 'Max turns',
    description:
      'The most turns one run may take, for every agent. A run that reaches it is stopped and fails with max_turns.',
    unit: 'turns',
    fieldLabel: 'Stop after',
  },
  cacheMissTokens: {
    label: 'Tell the session about cache misses',
    description:
      "When a request misses the prompt cache by this many tokens, with nothing to explain it, the hub tells the session, once per run. Every request's cache numbers are recorded either way.",
    unit: 'tokens',
    fieldLabel: 'Tell at',
    offPhrase: 'Off saves 0, so the session is never told',
  },
  worktreeIdleDays: {
    label: 'Remove abandoned worktrees',
    description:
      "How long a retired or deleted session's git worktree may sit unused before the hub removes it. Only one that is clean and fully pushed is removed; any other is kept and marked as needing your attention. Each project's Git section lists the ones it kept; the hub's worktrees API (GET /api/v1/worktrees) lists them too, and removes one on your say (DELETE; for one holding unsaved work, send back the lossToken its first refusal gives, and it is removed only while that work is unchanged and its session is not running).",
    unit: 'days',
    fieldLabel: 'Remove after',
    offPhrase: 'Off saves 0, so an idle worktree is never removed for that',
  },
  noteBudgetTokens: {
    label: 'Always-on note budget',
    description:
      "How many tokens of always-on agent notes (each note's title and when to read it) one agent's session may load up front in a project. A project can set its own budget, which replaces this one for that project only. Off removes the limit.",
    unit: 'tokens',
    fieldLabel: 'Budget',
    offPhrase: 'Off saves 0, so no agent has an always-on budget',
  },
};

const REFUSE_WORKERS_LABEL = 'Refuse continuing workers past the context limit';

export interface ListText {
  readonly label: string;
  readonly description: string;
  readonly unit: string;
  readonly fieldLabel: string;
}

export const listTexts: Readonly<Record<HubListName, ListText>> = {
  contextNudgeLevels: {
    label: 'Nudge at',
    description: `Send a reminder when an agent's conversation reaches each of these sizes (in tokens; a token is about three-quarters of a word). If "${REFUSE_WORKERS_LABEL}" is on, workers stop at the highest size here.`,
    unit: 'tokens',
    fieldLabel: 'Size',
  },
};

export interface ChoiceText {
  readonly label: string;
  readonly description: string;
}

export const choiceTexts: Readonly<Record<HubChoiceName, ChoiceText>> = {
  taskDependencyGate: {
    label: 'Card dependency gate',
    description:
      'How far a card must have got before a card that depends on it can be accepted: Done, In review or Needs review.',
  },
};

export interface ToggleText extends ChoiceText {
  // what the editor strip says beside the switch
  readonly ruleLine: string;
}

export const toggleTexts: Readonly<Record<HubToggleName, ToggleText>> = {
  refuseContextLimitWorkers: {
    label: REFUSE_WORKERS_LABEL,
    description:
      "When on, a worker's session (its agent dispatches no one) that has been reminded at the highest size in Nudge at can't be continued: a dispatch to it is refused, and the dispatcher is told to start a fresh agent instead. A lead's session (its agent has delegate lines in the org chart) still continues. When off, both continue.",
    ruleLine: 'On refuses workers only; leads still continue',
  },
  autoNameSessions: {
    label: 'Name new sessions with Haiku',
    description:
      'When on, a session you start with your own message is renamed a few seconds later to a title of 1 to 5 words that Haiku makes from that message. Each new session costs one Haiku call on your subscription, shown on the Usage page. A name you give the session first is kept. Sessions that agents dispatch keep the title made from their first message. When off, no call is made.',
    ruleLine: 'On costs one Haiku call per session you start',
  },
};

export interface SettingGroup {
  readonly title: string;
  readonly description?: string;
  readonly lists?: ReadonlyArray<HubListName>;
  readonly numbers: ReadonlyArray<HubSettingName>;
  readonly choices: ReadonlyArray<HubChoiceName>;
  readonly toggles: ReadonlyArray<HubToggleName>;
}

const HAND_OFF_REMINDERS_DESCRIPTION =
  "As an agent's conversation grows, it starts forgetting details. The hub reminds the agent to hand its work to a fresh copy of itself, which starts clean. Each reminder is sent once per session.";

/** The groups the ledger is split into, top to bottom; every setting sits in exactly one. */
export const settingGroups: ReadonlyArray<SettingGroup> = [
  { title: 'Capacity', numbers: ['maxRunningSessions'], choices: [], toggles: [] },
  {
    title: 'Timeouts and nudges',
    numbers: ['waitTimeoutSeconds', 'runNudgeSeconds', 'stallSeconds', 'maxTurns'],
    choices: [],
    toggles: [],
  },
  {
    title: 'Hand-off reminders',
    description: HAND_OFF_REMINDERS_DESCRIPTION,
    lists: ['contextNudgeLevels'],
    numbers: ['contextNudgeEveryTokens'],
    choices: [],
    toggles: ['refuseContextLimitWorkers'],
  },
  { title: 'Prompt cache', numbers: ['cacheMissTokens'], choices: [], toggles: [] },
  { title: 'Worktrees', numbers: ['worktreeIdleDays'], choices: [], toggles: [] },
  { title: 'Agent notes', numbers: ['noteBudgetTokens'], choices: [], toggles: [] },
  { title: 'Board', numbers: [], choices: ['taskDependencyGate'], toggles: [] },
  { title: 'Sessions', numbers: [], choices: [], toggles: ['autoNameSessions'] },
];

/** A number with thousands separators: 86400 as "86,400". */
export const grouped = (value: number): string => value.toLocaleString('en-US');

export const allowedListRange = (name: HubListName): string => {
  const { min, max } = hubListSpecs[name];
  return `Allowed ${grouped(min)} to ${grouped(max)}`;
};

/** What the spec allows, as the editor says it: "Allowed 5 to 86,400". 0 is the switch's, not the field's. */
export const allowedRange = (name: HubSettingName): string => {
  const { min, max } = hubSettingSpecs[name];
  return `Allowed ${grouped(min)} to ${grouped(max)}`;
};

/** A length of time in the units a person says it in: 1800 as "30 min", 5400 as "1 h 30 min". */
export const readingOf = (seconds: number): string => {
  const units = [
    ['d', 86_400],
    ['h', 3_600],
    ['min', 60],
    ['s', 1],
  ] as const;
  let left = seconds;
  const parts: Array<string> = [];
  for (const [unit, size] of units) {
    const count = Math.floor(left / size);
    left -= count * size;
    if (count > 0) {
      parts.push(`${count} ${unit}`);
    }
  }
  return parts.join(' ');
};

/** The reason the hub gave for a refusal, in the words it wrote for the owner. */
export const refusalText = (error: ApiError): string =>
  error.issues.map((issue) => issue.message).join(' ') || error.message;
