import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { textOf } from '../modules/claude/turnInput';
import type { Harness } from './harness';

/*
 * What the scheduled-job tool tests share (scheduler-tools.test.ts, scheduler-tool-reach.test.ts):
 * an agent runner stub that records each run it was given, a hold that keeps those runs going, and
 * a caller that calls a hub tool through the handler its own run was given.
 */

export const SCHEDULER_TOOLS = [
  'mcp__hub__list_scheduled_jobs',
  'mcp__hub__read_scheduled_job',
  'mcp__hub__create_scheduled_job',
  'mcp__hub__update_scheduled_job',
  'mcp__hub__delete_scheduled_job',
  'mcp__hub__run_scheduled_job_now',
  'mcp__hub__preview_schedule',
  'mcp__hub__read_scheduled_runs',
  'mcp__hub__read_scheduled_run',
];

export interface Started {
  sessionId: string;
  prompt: string;
  options: RunOptions;
}

export const started: Array<Started> = [];
// runs of the stub wait for this before they end
let gate: Promise<undefined> = Promise.resolve(undefined);

// Keeps every run the stub starts from now on going, until the returned function is called.
export const holdRuns = (): (() => undefined) => {
  const held = Promise.withResolvers<undefined>();
  gate = held.promise;
  return () => {
    held.resolve(undefined);
  };
};

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : textOf(prompt.at(-1) ?? '');

export const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  started.push({ sessionId: session.id, prompt: newestText(prompt), options });
  const done = (async (): Promise<Awaited<ReturnType<typeof startTurn>['done']>> => {
    await gate;
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: 'ok' }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  return { send: () => null, cancel: () => undefined, done };
};

export type Call = (tool: string, input: Record<string, unknown>) => Promise<string>;

// A caller of the hub tools a run was given.
export const callerFrom =
  (options: RunOptions): Call =>
  async (tool, input) => {
    const definition = (options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    const result = (await definition.handler(input, {
      signal: new AbortController().signal,
    })) as ToolText;
    return result.content.map((part) => part.text).join('\n');
  };

const waitForRun = async (prompt: string): Promise<Started> => {
  for (let waited = 0; waited < 2000; waited += 5) {
    const found = started.find((candidate) => candidate.prompt === prompt);
    if (found !== undefined) return found;
    await Bun.sleep(5);
  }
  throw new Error('waited for the stub in vain');
};

// Starts a run of the agent from the owner's chat in the project, and answers what the runner was
// given for it.
export const runOptionsOf = async (
  h: Harness,
  userId: number,
  agentId: number,
  projectId: number,
): Promise<RunOptions> => {
  const prompt = `caller run ${crypto.randomUUID()}`;
  const socket = h.connect(userId);
  await socket.opened;
  socket.send({ type: 'send', agentId, projectId, text: prompt });
  const run = await waitForRun(prompt);
  await socket.close();
  return run.options;
};

// A caller of the hub tools a run of the agent was given.
export const callerOf = async (
  h: Harness,
  userId: number,
  agentId: number,
  projectId: number,
): Promise<Call> => callerFrom(await runOptionsOf(h, userId, agentId, projectId));
