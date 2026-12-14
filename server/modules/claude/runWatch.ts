import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

export const CONTEXT_NUDGE_START_MARGIN_RATIO = 0.1;

export interface RunWatchSettings {
  runNudgeMs: number;
  contextNudgeTokens: number;
  contextNudged: boolean;
  stallMs: number;
}

export interface RunWatchActions {
  nudge: (kind: 'run' | 'context') => void;
  stall: () => void;
}

export interface RunWatch {
  note: (message: SDKMessage) => void;
  context: (tokens: number) => void;
  stop: () => void;
}

export const WAIT_TOOL_NAMES: ReadonlySet<string> = new Set([
  'mcp__hub__wait_for_agents',
  'mcp__hub__ask_agent',
  'mcp__hub__ask_user_question',
]);

interface OpenCall {
  name: string;
  main: boolean;
}

type Timer = ReturnType<typeof setTimeout>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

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

  let runNudged = false;
  let runTimer: Timer | null = null;
  let waitedMs = 0;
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

  let stallFired = false;
  let stallTimer: Timer | null = null;

  const touch = (): void => {
    if (stallTimer !== null) clearTimeout(stallTimer);
    stallTimer = null;
    if (stopped || stallFired || settings.stallMs === 0) return;
    stallTimer = setTimeout(() => {
      stallTimer = null;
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
