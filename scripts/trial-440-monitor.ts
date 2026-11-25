import { sequelize } from '../server/database/models';
import Run from '../server/database/models/Run';
import User from '../server/database/models/User';
import { saveAgent } from '../server/modules/library/agents';
import { cancelTurn } from '../server/modules/sessions/cancelTurn';
import { dispatch } from '../server/modules/sessions/dispatch';
import type { SessionEvent } from '../shared/validation/SessionEvent';

/*
 * TRIAL ONLY, never ported to a PR: card #440's trial of Claude Code's Monitor tool in the hub's own
 * runs. Run it as `bun scripts/trial-440-monitor.ts <owner user id>` in a throwaway container of the
 * hub's image, with /app this checkout, the hub server's environment (POSTGRES_*, DRAGONFLY_URL,
 * SECRETS_ENCRYPTION_KEY) and a restored COPY of the database. The hub server is not running, and
 * nothing here starts one: no trigger sweep, no worker, no GitHub call.
 *
 * It writes into the database it is pointed at: one agent (trial-440-monitor: haiku, tools Bash and
 * Monitor, no project, no role, no rule) and one new session, plus the run and transcript rows the
 * run itself writes. Never point it at a database that matters.
 *
 * The prompt goes through dispatch(), the function the session socket's `send` calls
 * (transport/ws/sessions.ts), with the default runner (claude/execute.ts startTurn), so the run gets
 * the hub's real options: confinement, input mode, the hub's always-on tools, and the owner's default
 * Claude account, whose token the hub's own code reads from the secrets store and hands to the CLI
 * on descriptor 3. This script never reads, prints or logs the token.
 *
 * It waits up to RUN_CAP_MS for the run to end (cancelling it past that), then prints the run's
 * facts and exits 0 whatever happened: the verdict is the reader's.
 */

const AGENT_NAME = 'trial-440-monitor';
const PROMPT =
  'Use the Monitor tool to watch the command `sleep 20; echo READY`. Wait for its line, then reply with exactly the line you received and nothing else.';
const RUN_CAP_MS = 5 * 60 * 1000;
// how long the run row's close, written in the background after the turn ends, is waited for
const RUN_ROW_CLOSE_WAIT_MS = 15_000;
const POLL_INTERVAL_MS = 250;

const sleepMs = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const parseUserId = (argument: string | undefined): number => {
  const userId = Number(argument);
  if (argument === undefined || !Number.isInteger(userId) || userId <= 0) {
    throw new Error('Usage: bun scripts/trial-440-monitor.ts <owner user id>');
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

// The run's row once its close has landed; null if it never closed within RUN_ROW_CLOSE_WAIT_MS.
const closedRunOf = async (sessionId: string): Promise<Run | null> => {
  const giveUpAt = Date.now() + RUN_ROW_CLOSE_WAIT_MS;
  while (Date.now() < giveUpAt) {
    const row = await Run.findOne({ where: { sessionId }, order: [['id', 'ASC']] });
    if (row?.endedAt !== null && row?.endedAt !== undefined) return row;
    await sleepMs(POLL_INTERVAL_MS);
  }
  return Run.findOne({ where: { sessionId }, order: [['id', 'ASC']] });
};

const describeTerminal = (terminal: SessionEvent | 'timeout'): string => {
  if (terminal === 'timeout') return `no end within ${RUN_CAP_MS / 1000} s, cancelled`;
  if (terminal.type === 'error') return `error event: ${terminal.message}`;
  if (terminal.type === 'turnEnd') {
    return `turnEnd isError=${terminal.isError} cancelled=${terminal.cancelled} terminalReason=${terminal.terminalReason ?? 'none'}`;
  }
  return `unexpected terminal event ${terminal.type}`;
};

// Each tool call once, in the order the model first announced it (toolUse goes out twice per call),
// and the turn's terminal event once it comes.
const watchEvents = (): {
  emit: (event: SessionEvent) => void;
  toolCallNames: Array<string>;
  terminal: Promise<SessionEvent>;
} => {
  const toolCallIds = new Set<string>();
  const toolCallNames: Array<string> = [];
  let announceTerminal: (event: SessionEvent) => void = () => undefined;
  const terminal = new Promise<SessionEvent>((resolve) => {
    announceTerminal = resolve;
  });
  const emit = (event: SessionEvent): void => {
    if (event.type === 'toolUse' && !toolCallIds.has(event.id)) {
      toolCallIds.add(event.id);
      toolCallNames.push(event.name);
    }
    if (event.type === 'turnEnd' || event.type === 'error') announceTerminal(event);
  };
  return { emit, toolCallNames, terminal };
};

const describeOutcome = (run: Run | null): string => {
  if (run === null) return 'no run row';
  return `${run.outcome ?? 'still open'}${run.error === null ? '' : ` (${run.error})`}`;
};

const printReport = (report: {
  run: Run | null;
  sessionId: string;
  ended: SessionEvent | 'timeout';
  toolCallNames: Array<string>;
}): void => {
  const { run, sessionId, ended, toolCallNames } = report;
  const startedAt = run?.startedAt ?? null;
  const endedAt = run?.endedAt ?? null;
  const seconds =
    startedAt === null || endedAt === null
      ? 'unknown'
      : ((endedAt.getTime() - startedAt.getTime()) / 1000).toFixed(1);
  const calls = toolCallNames.map((name, index) => `${index + 1}. ${name}`).join(', ');
  console.log(`run id:        ${run?.runId ?? 'none'}`);
  console.log(`session id:    ${sessionId}`);
  console.log(`started:       ${startedAt?.toISOString() ?? 'unknown'}`);
  console.log(`ended:         ${endedAt?.toISOString() ?? 'unknown'}`);
  console.log(`duration (s):  ${seconds}`);
  console.log(`ended how:     ${describeOutcome(run)}; ${describeTerminal(ended)}`);
  console.log(`closing reply: ${JSON.stringify(run?.reply ?? '')}`);
  console.log(`tool calls:    ${calls === '' ? 'none' : calls}`);
};

const trial = async (): Promise<void> => {
  const userId = parseUserId(process.argv[2]);
  const user = await User.findByPk(userId);
  if (user === null) throw new Error(`No user with id ${userId} in this database`);

  const agent = await saveAgent(userId, {
    name: AGENT_NAME,
    definition: '',
    defaultModel: 'haiku',
    defaultEffort: 'low',
    tools: ['Bash', 'Monitor'],
  });
  const { emit, toolCallNames, terminal } = watchEvents();

  // skipRelevance: the relevance picker is a separate model call before the run, not part of it
  const sessionId = await dispatch({
    userId,
    agentId: agent.id,
    projectId: null,
    text: PROMPT,
    skipRelevance: true,
    attach: () => emit,
  });

  const ended = await waitForTerminalEvent(terminal);
  if (ended === 'timeout') await cancelTurn(userId, sessionId);
  printReport({ run: await closedRunOf(sessionId), sessionId, ended, toolCallNames });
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
