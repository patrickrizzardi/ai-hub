import * as v from 'valibot';
import { dependencyGates } from './Board';
import type { DependencyGate } from './Board';

/*
 * The hub's own settings: one value each for the whole hub, every agent and every user, stored in
 * the single row of `hubSettings` (migration 24; cacheMissTokens added by 33) and read through
 * server/modules/settings/.
 *
 * maxRunningSessions   how many of one user's sessions may have a run going at once; a dispatch
 *                      through the hub tools that would start another is refused
 * waitTimeoutSeconds   the longest one hub tool call may take (the CLI's cap on the hub's tool
 *                      server); wait_for_agents, ask_agent and ask_user_question answer 3 s
 *                      before it. It is also the time limit of one Bash call in an agent's CLI
 *                      (claude/bashTimeout.ts)
 * runNudgeSeconds      a run's active time (waiting in wait_for_agents, ask_agent or
 *                      ask_user_question left out) after
 *                      which the hub asks the agent once to finish its step and report; 0 turns it
 *                      off
 * contextNudgeTokens   the context size at which the hub asks the agent, once per session, to finish
 *                      its step and report; 0 turns it off. The report of a session at or over it
 *                      also carries a note on its context for the agent that dispatched it
 * stallSeconds         how long a run may send nothing while no tool call is open before the hub
 *                      stops it; 0 turns it off
 * cacheMissTokens      how many tokens a request may fail to read from the prompt cache, with
 *                      nothing to explain it, before the hub tells the session once per run
 *                      (claude/cacheMiss.ts); 0 turns the notice off, and every request's numbers
 *                      are still recorded
 * worktreeIdleDays     how many days a retired session's git worktree may sit unused, clean and
 *                      fully pushed, before the hub removes it as abandoned (modules/worktrees/
 *                      reconcile.ts; migration 71); 0 never removes one for that reason
 * noteBudgetTokens    how many tokens of always-on agent notes (their headers: title and readWhen)
 *                      one agent's session may load up front in one project; a project's own
 *                      budget (PUT /api/v1/notes/budget/projects/:projectId) replaces it for
 *                      that project only (server/modules/notes/budget.ts; migration 97). 0 is
 *                      no limit: no agent has an always-on budget
 *
 * maxTurns            the most turns one run of any agent may take (the CLI's maxTurns). A run that reaches it fails with
 *                      kind max_turns. The nudges above only ask the agent to stop; this is the one
 *                      hard stop on a run that loops, so it has no off value (migration 120; it
 *                      replaced the per-agent cap of migration 113). The bounds are #438's
 *
 * refuseContextLimitWorkers  on or off, off by default: when on, dispatch_agent refuses to continue
 *                      a session at or over contextNudgeTokens whose agent dispatches no one (a
 *                      worker, by the org chart), and a lead's session continues. A toggle, not a
 *                      number, so it sits beside the choice settings (hubToggleSpecs) and follows
 *                      the same order: stored, environment, default. Only the setting lives here;
 *                      the refusal reads it from hubSettings()
 *
 * autoNameSessions   on or off, off by default: when on, a session the owner starts with a message of
 *                      their own is renamed in the background, once, to a title of 1 to 5 words
 *                      that Haiku makes from that message (sessions/sessionNamer.ts); it costs one
 *                      Haiku call per such session, so it is off until asked for. Its value is the
 *                      stored one, else off: it has no environment variable. Sessions an
 *                      agent dispatches keep the title made from their first message
 *
 * taskDependencyGate  the status a card must be at or past for a card that depends on it to be
 *                      accepted: done, inReview or needsReview (Board.ts meetsGate). It is a
 *                      choice, not a number, so it sits beside the numeric settings
 *                      (hubChoiceSpecs) and follows the same order: stored, environment, default
 *
 * A run is one message to the agent's closing reply (the code calls it a turn).
 *
 * A stored value wins; a stored null means "not set here", and the value then comes from the
 * environment variable, else the default. The bounds below apply to both.
 */

interface SettingSpec {
  // the environment variable read when nothing is stored
  env: string;
  fallback: number;
  min: number;
  max: number;
  // 0 is allowed below min and turns the feature off
  zeroAllowed: boolean;
}

const DAY_SECONDS = 86_400;

export const hubSettingSpecs = {
  maxRunningSessions: {
    env: 'HUB_MAX_RUNNING_SESSIONS',
    fallback: 8,
    min: 1,
    max: 100,
    zeroAllowed: false,
  },
  waitTimeoutSeconds: {
    env: 'HUB_TOOL_TIMEOUT_SECONDS',
    fallback: 1800,
    min: 5,
    max: DAY_SECONDS,
    zeroAllowed: false,
  },
  runNudgeSeconds: {
    env: 'HUB_RUN_NUDGE_SECONDS',
    fallback: 1800,
    min: 5,
    max: DAY_SECONDS,
    zeroAllowed: true,
  },
  contextNudgeTokens: {
    env: 'HUB_CONTEXT_NUDGE_TOKENS',
    fallback: 300_000,
    min: 1000,
    max: 1_000_000,
    zeroAllowed: true,
  },
  stallSeconds: {
    env: 'HUB_STALL_SECONDS',
    fallback: 600,
    min: 5,
    max: DAY_SECONDS,
    zeroAllowed: true,
  },
  cacheMissTokens: {
    env: 'HUB_CACHE_MISS_TOKENS',
    fallback: 128,
    min: 1,
    max: 1_000_000,
    zeroAllowed: true,
  },
  worktreeIdleDays: {
    env: 'HUB_WORKTREE_IDLE_DAYS',
    fallback: 7,
    min: 1,
    max: 365,
    zeroAllowed: true,
  },
  noteBudgetTokens: {
    env: 'HUB_NOTE_BUDGET_TOKENS',
    fallback: 2000,
    min: 1,
    max: 200_000,
    zeroAllowed: true,
  },
  maxTurns: {
    env: 'HUB_MAX_TURNS',
    fallback: 50,
    min: 1,
    max: 200,
    zeroAllowed: false,
  },
} as const satisfies Record<string, SettingSpec>;

// The settings that pick one of a list instead of a number. Same sources and order as the numeric
// ones; a stored or environment value outside the list is ignored with a warning.
export const hubChoiceSpecs = {
  taskDependencyGate: {
    env: 'HUB_TASK_DEPENDENCY_GATE',
    fallback: 'done',
    options: dependencyGates,
  },
} as const satisfies Record<
  string,
  { env: string; fallback: DependencyGate; options: ReadonlyArray<DependencyGate> }
>;

export type HubChoiceName = keyof typeof hubChoiceSpecs;

export interface ToggleSpec {
  // the environment variable read when nothing is stored; absent for a toggle that has none
  env?: string;
  fallback: boolean;
}

// The settings that are on or off. refuseContextLimitWorkers has the same sources and order as the
// others; an environment value is 'true' or 'false' (any case), and anything else is ignored with a
// warning. autoNameSessions has no environment variable: the stored value, else the default (the
// project's Settings in Code rule allows env vars only for per-environment values and secrets).
export const hubToggleSpecs = {
  refuseContextLimitWorkers: {
    env: 'HUB_REFUSE_WORKERS_PAST_CONTEXT',
    fallback: false,
  },
  autoNameSessions: {
    fallback: false,
  },
} as const satisfies Record<string, ToggleSpec>;

export type HubToggleName = keyof typeof hubToggleSpecs;

export const hubToggleNames = Object.keys(hubToggleSpecs) as Array<HubToggleName>;

export const hubChoiceNames = Object.keys(hubChoiceSpecs) as Array<HubChoiceName>;

export type HubSettingName = keyof typeof hubSettingSpecs;

export const hubSettingNames = Object.keys(hubSettingSpecs) as Array<HubSettingName>;

// Whether a value is allowed for the setting: a whole number in its bounds, or 0 where 0 is "off".
export const isAllowedValue = (name: HubSettingName, value: number): boolean => {
  const spec: SettingSpec = hubSettingSpecs[name];
  if (!Number.isSafeInteger(value)) return false;
  if (value === 0 && spec.zeroAllowed) return true;
  return value >= spec.min && value <= spec.max;
};

const boundsText = (name: HubSettingName): string => {
  const spec: SettingSpec = hubSettingSpecs[name];
  return `Must be a whole number from ${spec.min} to ${spec.max}${spec.zeroAllowed ? ', or 0' : ''}`;
};

const settingValue = (name: HubSettingName): v.GenericSchema<number> =>
  v.pipe(
    v.number(),
    v.check((value) => isAllowedValue(name, value), boundsText(name)),
  );

/*
 * PATCH /api/v1/settings: any subset of the settings; null clears a stored value so the
 * environment or the default applies again. An unknown name is refused.
 */
export const HubSettingsPatchSchema = v.strictObject({
  maxRunningSessions: v.optional(v.nullable(settingValue('maxRunningSessions'))),
  waitTimeoutSeconds: v.optional(v.nullable(settingValue('waitTimeoutSeconds'))),
  runNudgeSeconds: v.optional(v.nullable(settingValue('runNudgeSeconds'))),
  contextNudgeTokens: v.optional(v.nullable(settingValue('contextNudgeTokens'))),
  stallSeconds: v.optional(v.nullable(settingValue('stallSeconds'))),
  cacheMissTokens: v.optional(v.nullable(settingValue('cacheMissTokens'))),
  worktreeIdleDays: v.optional(v.nullable(settingValue('worktreeIdleDays'))),
  noteBudgetTokens: v.optional(v.nullable(settingValue('noteBudgetTokens'))),
  maxTurns: v.optional(v.nullable(settingValue('maxTurns'))),
  taskDependencyGate: v.optional(v.nullable(v.picklist(dependencyGates))),
  refuseContextLimitWorkers: v.optional(v.nullable(v.boolean())),
  autoNameSessions: v.optional(v.nullable(v.boolean())),
});

export type HubSettingsPatch = v.InferOutput<typeof HubSettingsPatchSchema>;

// One setting as GET and PATCH return it.
export const HubSettingSchema = v.object({
  // the value in force
  value: v.number(),
  // where it comes from
  source: v.picklist(['stored', 'environment', 'default']),
  // what is stored, null when nothing is
  stored: v.nullable(v.number()),
  // what applies when nothing is stored: the environment's value, else the default
  fallback: v.number(),
});

// A choice setting as GET and PATCH return it, in the numeric settings' shape with a text value.
export const HubChoiceSettingSchema = v.object({
  value: v.picklist(dependencyGates),
  source: v.picklist(['stored', 'environment', 'default']),
  stored: v.nullable(v.picklist(dependencyGates)),
  fallback: v.picklist(dependencyGates),
});

// A toggle setting as GET and PATCH return it, in the numeric settings' shape with a boolean value.
export const HubToggleSettingSchema = v.object({
  value: v.boolean(),
  source: v.picklist(['stored', 'environment', 'default']),
  stored: v.nullable(v.boolean()),
  fallback: v.boolean(),
});

// GET /api/v1/settings and the answer to a PATCH: every setting, and when the row last changed.
export const HubSettingsSchema = v.object({
  maxRunningSessions: HubSettingSchema,
  waitTimeoutSeconds: HubSettingSchema,
  runNudgeSeconds: HubSettingSchema,
  contextNudgeTokens: HubSettingSchema,
  stallSeconds: HubSettingSchema,
  cacheMissTokens: HubSettingSchema,
  worktreeIdleDays: HubSettingSchema,
  noteBudgetTokens: HubSettingSchema,
  maxTurns: HubSettingSchema,
  taskDependencyGate: HubChoiceSettingSchema,
  refuseContextLimitWorkers: HubToggleSettingSchema,
  autoNameSessions: HubToggleSettingSchema,
  updatedAt: v.string(),
});

export type HubSetting = v.InferOutput<typeof HubSettingSchema>;
export type HubChoiceSetting = v.InferOutput<typeof HubChoiceSettingSchema>;
export type HubToggleSetting = v.InferOutput<typeof HubToggleSettingSchema>;
export type HubSettingsView = v.InferOutput<typeof HubSettingsSchema>;

// The values in force, the shape everything in the hub that needs a setting reads.
export type HubSettingValues = Record<HubSettingName, number> &
  Record<HubChoiceName, DependencyGate> &
  Record<HubToggleName, boolean>;
