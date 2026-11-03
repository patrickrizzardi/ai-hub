import * as v from 'valibot';

/*
 * Acceptance checks (migration 66; server/modules/board/checks.ts, server/modules/checks/): what
 * proves a card done. A `command` is run by the hub against a frozen copy of the card's project
 * tree (its files, with no git history), sandboxed with no network and read-only, and passes on
 * exit 0; a `human` look is the owner's, who approves the card once its commands pass. Only a lead of the card's assignee or the owner sets
 * them, and a card with checks reaches done only through them (moves.ts).
 */
export const checkKinds = ['command', 'human'] as const;
export const checkRunStatuses = ['running', 'pass', 'fail', 'error'] as const;

export type CheckKind = (typeof checkKinds)[number];
export type CheckRunStatus = (typeof checkRunStatuses)[number];

// The most checks a card holds, and the longest a command or a look may be.
export const TASK_CHECKS_MAX = 20;
export const CHECK_TEXT_MAX = 4000;

const CheckTextSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'Required'),
  v.maxLength(CHECK_TEXT_MAX),
);

// One check as it is written: a shell command the hub runs, or what the owner looks at.
export const TaskCheckInputSchema = v.union([
  v.strictObject({ command: CheckTextSchema }),
  v.strictObject({ human: CheckTextSchema }),
]);

export type TaskCheckInput = v.InferOutput<typeof TaskCheckInputSchema>;

export const TaskChecksSchema = v.pipe(v.array(TaskCheckInputSchema), v.maxLength(TASK_CHECKS_MAX));

/*
 * A card's exitTest once it has checks: written by the hub from them, one line each, so every
 * reader of exitTest sees what proves the card done. Null for no checks.
 */
export const renderChecks = (
  checks: ReadonlyArray<{ kind: CheckKind; run: string | null; what: string | null }>,
): string | null =>
  checks.length === 0
    ? null
    : checks
        .map((check) =>
          check.kind === 'command' ? `- run: ${check.run ?? ''}` : `- look: ${check.what ?? ''}`,
        )
        .join('\n');

export const TaskCheckViewSchema = v.object({
  id: v.number(),
  kind: v.picklist(checkKinds),
  // the command, for a command check; null for a human one
  run: v.nullable(v.string()),
  // what the owner looks at, for a human check; null for a command
  what: v.nullable(v.string()),
  setByKind: v.picklist(['owner', 'agent', 'hub']),
  // the agent that set it, when an agent did (null once that agent is deleted)
  setByAgentId: v.nullable(v.number()),
  version: v.number(),
});

export type TaskCheckView = v.InferOutput<typeof TaskCheckViewSchema>;

// One command check's result in a run.
export const CheckResultSchema = v.object({
  checkId: v.number(),
  run: v.string(),
  // null when the process was killed by a signal
  exitCode: v.nullable(v.number()),
  signal: v.nullable(v.string()),
  timedOut: v.boolean(),
  durationMs: v.number(),
  // the last characters of its stdout and stderr, merged in arrival order (CHECK_TAIL_MAX)
  tail: v.string(),
});

export type CheckResult = v.InferOutput<typeof CheckResultSchema>;

// The most of a check's output a result keeps.
export const CHECK_TAIL_MAX = 4000;

// One command check's result as the board's list carries it: how it ended, without its command or
// output (read_task and GET /tasks/:id carry those).
export const CheckResultSummarySchema = v.object({
  checkId: v.number(),
  exitCode: v.nullable(v.number()),
  timedOut: v.boolean(),
  durationMs: v.number(),
});

export type CheckResultSummary = v.InferOutput<typeof CheckResultSummarySchema>;

const checkRunEntries = {
  id: v.number(),
  status: v.picklist(checkRunStatuses),
  // the git tree sha of the workspace the run checked; null until it is taken, and on an error
  // before it was
  tree: v.nullable(v.string()),
  // why the run could not run, for an error
  error: v.nullable(v.string()),
  startedAt: v.string(),
  finishedAt: v.nullable(v.string()),
};

// A card's latest run as every list of cards carries it (the board, the waiting list, rowUpdated
// frames): its status and each check's outcome, never the output.
export const CheckRunSummarySchema = v.object({
  ...checkRunEntries,
  results: v.array(CheckResultSummarySchema),
});

export type CheckRunSummary = v.InferOutput<typeof CheckRunSummarySchema>;

// A card's latest run whole, with each check's command, signal and output tail: the single-card
// reads only (GET /tasks/:id, read_task).
export const CheckRunViewSchema = v.object({
  ...checkRunEntries,
  results: v.array(CheckResultSchema),
});

export type CheckRunView = v.InferOutput<typeof CheckRunViewSchema>;
