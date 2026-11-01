import type { TranscriptEntry } from '../api/types';
import type { LiveSession } from './live';

/*
 * A tool call as the page shows it, built the same way from the two places it arrives: the live
 * toolUse and toolResult events (folded by live.ts) and the toolUse and toolResult entries of a
 * reloaded transcript. Both halves share an `id`, and the result can sit on a later transcript page
 * than its call, so the halves are paired over the whole list held, never page by page.
 */

/** The hub's dispatch tool: its result names the session the call created or continued. */
export const dispatchTool = 'mcp__hub__dispatch_agent';

const hubPrefix = 'mcp__hub__';

export interface ToolOutcome {
  readonly ok: boolean;
  /** The result's text, already cut by the server. */
  readonly output: string;
  readonly durationMs: number;
  /** Set only on a dispatch call's result. */
  readonly childSessionId?: string | undefined;
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  /** The server's one-line description of the step. */
  readonly label: string;
  /** When the call started, in ms; null when the server's time did not parse. */
  readonly startedAt: number | null;
  /** Null until the result arrives, from whichever source has it first. */
  readonly result: ToolOutcome | null;
  /**
   * The turn the call belonged to has ended. A call with no result in a turn that is over will
   * never get one (the run was killed), however busy the session is with a later turn.
   */
  readonly over: boolean;
}

export const parseStart = (iso: string): number | null => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};

/**
 * Every call a reloaded transcript holds, in order, each paired with its result when one was
 * stored. The transcript marks no turn boundary on a call, so a call counts as over once a later
 * user message that started a turn (`midTurn` false: a plain send, an interrupt, a wake-up) is
 * stored: that message could only start a turn once the earlier one had ended. A later
 * `midTurn` message arrives inside the running turn, and a later assistant entry is narration of
 * it, so neither says anything. A trailing call in the last turn is not over; the session being
 * idle says it is not running.
 */
export const storedToolCalls = (
  entries: ReadonlyArray<TranscriptEntry>,
): ReadonlyMap<string, ToolCall> => {
  const calls = new Map<string, ToolCall>();
  const results = new Map<string, ToolOutcome>();
  let pending: Array<string> = [];
  const over = new Set<string>();
  for (const entry of entries) {
    if (entry.type === 'toolUse') {
      pending.push(entry.id);
      calls.set(entry.id, {
        id: entry.id,
        name: entry.name,
        label: entry.label,
        startedAt: parseStart(entry.startedAt),
        result: null,
        over: false,
      });
    } else if (entry.type === 'toolResult') {
      results.set(entry.id, {
        ok: entry.ok,
        output: entry.output,
        durationMs: entry.durationMs,
        childSessionId: entry.childSessionId,
      });
    } else if (entry.type === 'message' && entry.role === 'user' && !entry.midTurn) {
      pending.forEach((id) => over.add(id));
      pending = [];
    }
  }
  for (const [id, call] of calls) {
    calls.set(id, { ...call, result: results.get(id) ?? null, over: over.has(id) });
  }
  return calls;
};

/**
 * The page's calls, merged by id from what both sources know: the stored transcript and the live
 * stream. A result comes from whichever side has one (the transcript's snapshot may predate it,
 * the live copy may predate a reconnect or a call it never saw), and a call is over when either
 * side says its turn ended. Stored calls come first, then the live ones the transcript lacks.
 */
export const mergedToolCalls = (
  entries: ReadonlyArray<TranscriptEntry>,
  live: LiveSession,
): Map<string, ToolCall> => {
  const calls = new Map(storedToolCalls(entries));
  for (const item of live.items) {
    if (item.kind === 'tool') {
      const held = calls.get(item.call.id) ?? item.call;
      calls.set(item.call.id, {
        ...held,
        result: held.result ?? item.call.result,
        over: held.over || item.turn < live.turn,
      });
    }
  }
  for (const [id, call] of calls) {
    const answered = live.results[id]?.outcome;
    if (call.result === null && answered !== undefined) {
      calls.set(id, { ...call, result: answered });
    }
  }
  return calls;
};

export const toolCalls = (
  entries: ReadonlyArray<TranscriptEntry>,
  live: LiveSession,
): Array<ToolCall> => [...mergedToolCalls(entries, live).values()];

/** A call is running: no result yet, in a turn that has not ended, while the agent is working. */
export const isOpen = (call: ToolCall, active: boolean): boolean =>
  active && call.result === null && !call.over;

/** The latest running call: what the agent is doing now, when it is doing a tool. */
export const openTool = (calls: ReadonlyArray<ToolCall>, active: boolean): ToolCall | null =>
  [...calls].reverse().find((call) => isOpen(call, active)) ?? null;

/**
 * A call's name and what it was called on, for the row: the tool's name (a hub tool without its
 * prefix) and the label with that name cut off its front, since the label often starts with it.
 */
export const toolWords = (call: ToolCall): { name: string; detail: string } => {
  const name = call.name.startsWith(hubPrefix) ? call.name.slice(hubPrefix.length) : call.name;
  const detail = call.label.startsWith(`${name} `) ? call.label.slice(name.length + 1) : call.label;
  return { name, detail: detail === name ? '' : detail };
};
