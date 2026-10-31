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
  /** Null until the result arrives. */
  readonly result: ToolOutcome | null;
}

export const parseStart = (iso: string): number | null => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};

/** Every call a reloaded transcript holds, in order, each paired with its result when one was stored. */
export const storedToolCalls = (
  entries: ReadonlyArray<TranscriptEntry>,
): ReadonlyMap<string, ToolCall> => {
  const calls = new Map<string, ToolCall>();
  for (const entry of entries) {
    if (entry.type === 'toolUse') {
      calls.set(entry.id, {
        id: entry.id,
        name: entry.name,
        label: entry.label,
        startedAt: parseStart(entry.startedAt),
        result: null,
      });
    }
  }
  for (const entry of entries) {
    const call = entry.type === 'toolResult' ? calls.get(entry.id) : undefined;
    if (entry.type === 'toolResult' && call !== undefined) {
      calls.set(entry.id, {
        ...call,
        result: {
          ok: entry.ok,
          output: entry.output,
          durationMs: entry.durationMs,
          childSessionId: entry.childSessionId,
        },
      });
    }
  }
  return calls;
};

/** The stored calls, then the live ones the transcript does not hold yet. */
export const toolCalls = (
  entries: ReadonlyArray<TranscriptEntry>,
  live: LiveSession,
): Array<ToolCall> => {
  const stored = storedToolCalls(entries);
  const fresh = live.items.flatMap((item) =>
    item.kind === 'tool' && !stored.has(item.call.id) ? [item.call] : [],
  );
  return [...stored.values(), ...fresh];
};

/** The latest call that has not answered: what the agent is doing now, when it is doing a tool. */
export const openTool = (calls: ReadonlyArray<ToolCall>): ToolCall | null =>
  [...calls].reverse().find((call) => call.result === null) ?? null;

/**
 * A call's name and what it was called on, for the row: the tool's name (a hub tool without its
 * prefix) and the label with that name cut off its front, since the label often starts with it.
 */
export const toolWords = (call: ToolCall): { name: string; detail: string } => {
  const name = call.name.startsWith(hubPrefix) ? call.name.slice(hubPrefix.length) : call.name;
  const detail = call.label.startsWith(`${name} `) ? call.label.slice(name.length + 1) : call.label;
  return { name, detail: detail === name ? '' : detail };
};
