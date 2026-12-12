import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

/*
 * What the hub watches while one run streams (a run is one message to the agent's closing reply;
 * the code calls it a turn), from the run's own stream, and the three things it acts on. Each is a
 * hub setting (modules/settings/), read when the run starts, and 0 turns it off.
 *
 *  - The run nudge (runNudgeMs): once the run's active time passes it, the hub asks the agent once
 *    to finish its step and report. Active time is wall clock from the run's start, leaving out the
 *    time a wait_for_agents, ask_agent or ask_user_question call was open, so a lead waiting on its
 *    agents, or an agent waiting for the answer to its question (from its dispatcher or the owner),
 *    does not trip it; a long tool call of any other kind counts.
 *  - The context nudge (contextNudgeTokens): the first time that the context after a model step is
 *    at or over its threshold, the same ask, worded for a large context. The threshold is the
 *    setting, or the run's first reading plus CONTEXT_NUDGE_START_MARGIN_RATIO of the setting when
 *    that is more: a run the hub loads at or near the setting (a successor carrying its chain's
 *    conversation) is not nudged at its first step, only once it has
 *    grown past where it started. It goes once per SESSION, not once per run: a run that resumes a session which was nudged before (`contextNudged`, stored on the
 *    session row once the model has begun the nudge, execute.ts) is never nudged for its context,
 *    however large it starts; a run that ended before the model began it leaves the session
 *    un-nudged, so its next run asks once it has grown. Otherwise a
 *    session that stays large would be told to wrap up and start no new work at the first step of
 *    every task it is given. The reading is the one the session's context event
 *    carries (execute.ts), so it is available after every step, mid-run. What the session's dispatcher is told about a large
 *    context is a separate matter (claude/tools/contract.ts reportText).
 *  - The stall watchdog (stallMs): when nothing at all has arrived on the stream for that long and
 *    no tool call is open, the run is taken for hung and stopped. Every message counts as activity,
 *    a subagent's and the CLI's progress messages included. A tool call is open from its tool_use
 *    to its tool_result; the hub's own tools are tool calls like any other, so an agent waiting in
 *    wait_for_agents is never stalled. A long tool call is bounded by the CLI's own tool timeout,
 *    not by this. The tool_result closing a call is itself activity, so the clock starts again from
 *    there.
 *
 * A nudge is a hub message the run's caller sends into the run (execute.ts), which the CLI hands the
 * model at its next tool boundary; nothing is stopped and the agent may ignore it. The run nudge and
 * the stall watchdog fire at most once per run, and every run starts with fresh clocks; the context
 * nudge at most once per session (above). stop() clears every timer: called
 * when the run ends, however it ends, so nothing outlives it.
 *
 * Timers are the global setTimeout and Date.now, so a test drives them with fake timers.
 */

export const CONTEXT_NUDGE_START_MARGIN_RATIO = 0.1;

export interface RunWatchSettings {
  runNudgeMs: number;
  contextNudgeTokens: number;
  // the session's agent was already context-nudged, in an earlier run or by an earlier message
  contextNudged: boolean;
  stallMs: number;
}

export interface RunWatchActions {
  nudge: (kind: 'run' | 'context') => void;
  stall: () => void;
}

export interface RunWatch {
  // takes every message of the run's stream
  note: (message: SDKMessage) => void;
  // the context after the latest main-loop model step
  context: (tokens: number) => void;
  stop: () => void;
}

// the calls that wait on another agent or on the owner, whose open time is not active time
export const WAIT_TOOL_NAMES: ReadonlySet<string> = new Set([
  'mcp__hub__wait_for_agents',
  'mcp__hub__ask_agent',
  'mcp__hub__ask_user_question',
]);

interface OpenCall {
  name: string;
  // the main loop's own call (not a subagent's)
  main: boolean;
}

type Timer = ReturnType<typeof setTimeout>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

// The tool_use blocks in a list of content blocks, by id and name.
const toolUses = (content: unknown): Array<{ id: string; name: string }> =>
  Array.isArray(content)
    ? content.flatMap((block: unknown) =>
        isRecord(block) &&
        block['type'] === 'tool_use' &&
        typeof block['id'] === 'string' &&
        typeof block['name'] === 'string'
          ? [{ id: block['id'], name: block['name'] }]
          : [],
      )
    : [];

// The ids of the tool calls a list of content blocks answers.
const toolResults = (content: unknown): Array<string> =>
  Array.isArray(content)
    ? content.flatMap((block: unknown) =>
        isRecord(block) &&
        block['type'] === 'tool_result' &&
        typeof block['tool_use_id'] === 'string'
          ? [block['tool_use_id']]
          : [],
      )
    : [];

export const createRunWatch = (settings: RunWatchSettings, actions: RunWatchActions): RunWatch => {
  const open = new Map<string, OpenCall>();
  const started = Date.now();
  let stopped = false;

  // run nudge
  let runNudged = false;
  let runTimer: Timer | null = null;
  // time spent with a waiting call open (WAIT_TOOL_NAMES), closed stretches only
  let waitedMs = 0;
  // when the current stretch with a wait open began; null while none is open
  let waitingSince: number | null = null;

  const activeMs = (): number => {
    const now = Date.now();
    return now - started - waitedMs - (waitingSince === null ? 0 : now - waitingSince);
  };

  const scheduleRunNudge = (): void => {
    if (runTimer !== null) clearTimeout(runTimer);
    runTimer = null;
    if (stopped || runNudged || settings.runNudgeMs === 0 || waitingSince !== null) return;
    runTimer = setTimeout(
      () => {
        runTimer = null;
        if (stopped || runNudged || waitingSince !== null) return;
        runNudged = true;
        actions.nudge('run');
      },
      Math.max(0, settings.runNudgeMs - activeMs()),
    );
  };

  const waitsOpen = (): number => {
    let count = 0;
    for (const call of open.values()) if (WAIT_TOOL_NAMES.has(call.name)) count += 1;
    return count;
  };

  // after any change to the open calls: starts or ends a stretch spent waiting
  const recountWaits = (): void => {
    const waiting = waitsOpen() > 0;
    if (waiting && waitingSince === null) {
      waitingSince = Date.now();
      scheduleRunNudge();
    } else if (!waiting && waitingSince !== null) {
      waitedMs += Date.now() - waitingSince;
      waitingSince = null;
      scheduleRunNudge();
    }
  };

  // stall watchdog
  let stallFired = false;
  let stallTimer: Timer | null = null;

  const touch = (): void => {
    if (stallTimer !== null) clearTimeout(stallTimer);
    stallTimer = null;
    if (stopped || stallFired || settings.stallMs === 0) return;
    stallTimer = setTimeout(() => {
      stallTimer = null;
      // an open call ends with a tool_result, which is activity and starts the clock again
      if (stopped || open.size > 0) return;
      stallFired = true;
      actions.stall();
    }, settings.stallMs);
  };

  const openCall = (id: string, name: string, main: boolean): void => {
    if (!open.has(id)) open.set(id, { name, main });
  };

  const note: RunWatch['note'] = (message) => {
    if (stopped) return;
    const main = !('parent_tool_use_id' in message) || message.parent_tool_use_id === null;
    if (message.type === 'stream_event') {
      const { event } = message;
      // a new main-loop model call starts only once every call of the step before has its result,
      // so a call still marked open then (cut off before it ran) is not running
      if (event.type === 'message_start' && main) {
        for (const [id, call] of open) if (call.main) open.delete(id);
      } else if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
        openCall(event.content_block.id, event.content_block.name, main);
      }
    } else if (message.type === 'assistant') {
      for (const use of toolUses(message.message.content)) openCall(use.id, use.name, main);
    } else if (message.type === 'user') {
      for (const id of toolResults(message.message.content)) open.delete(id);
    }
    recountWaits();
    touch();
  };

  let { contextNudged } = settings;
  let contextAtStart: number | null = null;
  const context: RunWatch['context'] = (tokens) => {
    if (stopped) return;
    contextAtStart ??= tokens;
    if (contextNudged || settings.contextNudgeTokens === 0) return;
    const marginTokens = settings.contextNudgeTokens * CONTEXT_NUDGE_START_MARGIN_RATIO;
    const thresholdTokens = Math.max(settings.contextNudgeTokens, contextAtStart + marginTokens);
    if (tokens < thresholdTokens) return;
    contextNudged = true;
    actions.nudge('context');
  };

  const stop: RunWatch['stop'] = () => {
    stopped = true;
    if (runTimer !== null) clearTimeout(runTimer);
    if (stallTimer !== null) clearTimeout(stallTimer);
    runTimer = null;
    stallTimer = null;
  };

  scheduleRunNudge();
  touch();
  return { note, context, stop };
};
