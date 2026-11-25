import { sequelize } from '../server/database/models';
import Run from '../server/database/models/Run';
import User from '../server/database/models/User';
import { bashTimeoutEnv } from '../server/modules/claude/bashTimeout';
import { saveAgent } from '../server/modules/library/agents';
import { cancelTurn } from '../server/modules/sessions/cancelTurn';
import { dispatch } from '../server/modules/sessions/dispatch';
import { hubSettings } from '../server/modules/settings/hubSettings';
import type { SessionEvent } from '../shared/validation/SessionEvent';

/*
 * TRIAL ONLY, never ported to a PR: card #440's trial of option D (a foreground wait, the Bash time
 * limit following the hub's waitTimeoutSeconds, and the prompt line that says Monitor is not
 * available) in the hub's own runs. Run it as `bun scripts/trial-440-bash.ts <owner user id>` in a
 * throwaway container of the hub's image, with /app this checkout, the hub server's environment
 * (POSTGRES_*, DRAGONFLY_URL, SECRETS_ENCRYPTION_KEY) and a restored COPY of the database. The hub
 * server is not running, and nothing here starts one: no trigger sweep, no worker, no GitHub call.
 *
 * It writes into the database it is pointed at: one agent (trial-440-bash: haiku, tools Bash only,
 * no project, no role, no rule) and one new session, plus the run and transcript rows the runs
 * themselves write. Never point it at a database that matters.
 *
 * The three prompts go one after another into the same session through dispatch(), the function the
 * session socket's `send` calls (transport/ws/sessions.ts), with the default runner (claude/
 * execute.ts startTurn), so each run gets the hub's real options: confinement, input mode, the
 * hub's always-on tools, the CLI environment with the Bash limits from waitTimeoutSeconds, and the
 * owner's default Claude account, whose token the hub's own code reads from the secrets store and
 * hands to the CLI on descriptor 3. This script never reads, prints or logs the token.
 *
 * Each prompt waits up to RUN_CAP_MS for its run to end (cancelling it past that) before the next
 * is sent. It then prints each run's facts and each tool call, and exits 0 whatever happened: the
 * verdict is the reader's.
 */

const AGENT_NAME = 'trial-440-bash';
const PROMPTS: ReadonlyArray<string> = [
  'Run `sleep 30` in the foreground with the Bash tool, exactly that command. Then reply with the exact text the tool returned, word for word.',
  "With one Bash call, start this in the background: `(sleep 20; touch /tmp/done) &`. Then, with a second, separate Bash call in the foreground, run exactly `until [ -f /tmp/done ]; do sleep 2; done; echo DONE`. Reply with the second call's output and nothing else.",
  "Quote, word for word, every line of your Bash tool's description that mentions sleep, loops, waiting, timeouts or Monitor. Nothing else.",
];
const RUN_CAP_MS = 5 * 60 * 1000;
// how long the run row's close, written in the background after the turn ends, is waited for
const RUN_ROW_CLOSE_WAIT_MS = 15_000;
const POLL_INTERVAL_MS = 250;
// how much of a tool result is printed
const RESULT_PRINT_MAX = 1500;

const sleepMs = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const parseUserId = (argument: string | undefined): number => {
  const userId = Number(argument);
  if (argument === undefined || !Number.isInteger(userId) || userId <= 0) {
    throw new Error('Usage: bun scripts/trial-440-bash.ts <owner user id>');
  }
  return userId;
};

/*
 * Resolves with the turn's terminal event (turnEnd or error: every turn ends with exactly one,
 * shared/validation/SessionEvent.ts) or with 'timeout' once RUN_CAP_MS has passed. O(1) time. The
 * cap's timer is left running when the event wins: the script ends with process.exit.
 */
const waitForTerminalEvent = async (
  terminal: Promise<SessionEvent>,
): Promise<SessionEvent | 'timeout'> =>
  Promise.race([terminal, sleepMs(RUN_CAP_MS).then((): 'timeout' => 'timeout')]);

// The session's run number `index` (0 is the first), once its close has landed; null if the row is
// missing, and the row as it stands if it never closed within RUN_ROW_CLOSE_WAIT_MS.
const closedRunOf = async (sessionId: string, index: number): Promise<Run | null> => {
  const rowAt = async (): Promise<Run | null> =>
    (await Run.findAll({ where: { sessionId }, order: [['id', 'ASC']] }))[index] ?? null;
  const giveUpAt = Date.now() + RUN_ROW_CLOSE_WAIT_MS;
  while (Date.now() < giveUpAt) {
    const row = await rowAt();
    if (row?.endedAt !== null && row?.endedAt !== undefined) return row;
    await sleepMs(POLL_INTERVAL_MS);
  }
  return rowAt();
};

const describeTerminal = (terminal: SessionEvent | 'timeout'): string => {
  if (terminal === 'timeout') return `no end within ${RUN_CAP_MS / 1000} s, cancelled`;
  if (terminal.type === 'error') return `error event: ${terminal.message}`;
  if (terminal.type === 'turnEnd') {
    return `turnEnd isError=${terminal.isError} cancelled=${terminal.cancelled} terminalReason=${terminal.terminalReason ?? 'none'}`;
  }
  return `unexpected terminal event ${terminal.type}`;
};

// One tool call as the events show it. The label is the command's first line cut to 120 characters
// (claude/toolEvents.ts), which holds every command this trial's prompts name.
interface ToolCall {
  name: string;
  command: string;
  // the CLI's time for the whole call, before it runs (the second toolUse announcement)
  startedAt: string;
  // the hub's clock when the toolResult event arrived, and the duration the event reports
  resultAt: string | null;
  durationMs: number | null;
  ok: boolean | null;
  output: string | null;
}

// Each tool call once, in the order the model first announced it (toolUse goes out twice per call,
// and the second carries the CLI's start time), with its result, and the turn's terminal event once
// it comes.
const watchEvents = (): {
  emit: (event: SessionEvent) => void;
  toolCalls: Map<string, ToolCall>;
  terminal: Promise<SessionEvent>;
} => {
  const toolCalls = new Map<string, ToolCall>();
  let announceTerminal: (event: SessionEvent) => void = () => undefined;
  const terminal = new Promise<SessionEvent>((resolve) => {
    announceTerminal = resolve;
  });
  const emit = (event: SessionEvent): void => {
    if (event.type === 'toolUse') {
      const known = toolCalls.get(event.id);
      toolCalls.set(event.id, {
        name: event.name,
        command: event.label,
        startedAt: event.startedAt,
        resultAt: known?.resultAt ?? null,
        durationMs: known?.durationMs ?? null,
        ok: known?.ok ?? null,
        output: known?.output ?? null,
      });
    }
    if (event.type === 'toolResult') {
      const known = toolCalls.get(event.id);
      if (known !== undefined) {
        toolCalls.set(event.id, {
          ...known,
          resultAt: new Date().toISOString(),
          durationMs: event.durationMs,
          ok: event.ok,
          output: event.output,
        });
      }
    }
    if (event.type === 'turnEnd' || event.type === 'error') announceTerminal(event);
  };
  return { emit, toolCalls, terminal };
};

const describeOutcome = (run: Run | null): string => {
  if (run === null) return 'no run row';
  return `${run.outcome ?? 'still open'}${run.error === null ? '' : ` (${run.error})`}`;
};

const printToolCall = (call: ToolCall, position: number): void => {
  const output = call.output === null ? '(no result)' : call.output.slice(0, RESULT_PRINT_MAX);
  console.log(`  ${position}. tool:     ${call.name}`);
  console.log(`     command:  ${call.command}`);
  console.log(`     start:    ${call.startedAt}`);
  console.log(`     end:      ${call.resultAt ?? 'no result'}`);
  console.log(
    `     duration: ${call.durationMs === null ? 'unknown' : (call.durationMs / 1000).toFixed(1)} s (ok=${call.ok ?? 'unknown'})`,
  );
  console.log(`     result:   ${JSON.stringify(output)}`);
};

const printReport = (report: {
  number: number;
  run: Run | null;
  ended: SessionEvent | 'timeout';
  toolCalls: Map<string, ToolCall>;
}): void => {
  const { number, run, ended, toolCalls } = report;
  const startedAt = run?.startedAt ?? null;
  const endedAt = run?.endedAt ?? null;
  const seconds =
    startedAt === null || endedAt === null
      ? 'unknown'
      : ((endedAt.getTime() - startedAt.getTime()) / 1000).toFixed(1);
  console.log(`\n=== run ${number} of ${PROMPTS.length} ===`);
  console.log(`prompt:        ${PROMPTS[number - 1] ?? ''}`);
  console.log(`run id:        ${run?.runId ?? 'none'}`);
  console.log(`started:       ${startedAt?.toISOString() ?? 'unknown'}`);
  console.log(`ended:         ${endedAt?.toISOString() ?? 'unknown'}`);
  console.log(`duration (s):  ${seconds}`);
  console.log(`ended how:     ${describeOutcome(run)}; ${describeTerminal(ended)}`);
  console.log(`closing reply: ${JSON.stringify(run?.reply ?? '')}`);
  console.log(`tool calls:    ${toolCalls.size === 0 ? 'none' : toolCalls.size}`);
  [...toolCalls.values()].forEach((call, index) => printToolCall(call, index + 1));
};

// One prompt into the session (a new one for the first), waited for to its end, then reported.
const sendAndReport = async (
  { userId, agentId, sessionId }: { userId: number; agentId: number; sessionId: string | null },
  number: number,
): Promise<string> => {
  const { emit, toolCalls, terminal } = watchEvents();
  const text = PROMPTS[number - 1] ?? '';
  // skipRelevance: the relevance picker is a separate model call before the run, not part of it
  const sent = await dispatch({
    userId,
    ...(sessionId === null ? { agentId, projectId: null } : { sessionId }),
    text,
    skipRelevance: true,
    attach: () => emit,
  });
  const ended = await waitForTerminalEvent(terminal);
  if (ended === 'timeout') await cancelTurn(userId, sent);
  printReport({ number, run: await closedRunOf(sent, number - 1), ended, toolCalls });
  return sent;
};

const trial = async (): Promise<void> => {
  const userId = parseUserId(process.argv[2]);
  const user = await User.findByPk(userId);
  if (user === null) throw new Error(`No user with id ${userId} in this database`);

  const settings = await hubSettings();
  console.log(`waitTimeoutSeconds in force: ${settings.waitTimeoutSeconds}`);
  console.log(`Bash env the runs get:       ${JSON.stringify(bashTimeoutEnv(settings))}`);

  const agent = await saveAgent(userId, {
    name: AGENT_NAME,
    definition: '',
    defaultModel: 'haiku',
    defaultEffort: 'low',
    tools: ['Bash'],
  });

  let sessionId: string | null = null;
  for (let number = 1; number <= PROMPTS.length; number += 1) {
    sessionId = await sendAndReport({ userId, agentId: agent.id, sessionId }, number);
    if (number === 1) console.log(`session id: ${sessionId}`);
  }
};

try {
  await trial();
} catch (error) {
  console.log(
    `trial failed before a run could be read: ${error instanceof Error ? error.message : String(error)}`,
  );
} finally {
  await sequelize.close();
}
process.exit(0);
