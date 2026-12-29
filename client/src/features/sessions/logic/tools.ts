import { CLOSING_REPLY_MARKER, REPLY_TOOLS } from '@shared/validation/ToolEvent';

import type { SessionView, TranscriptEntry } from '../api/types';
import type { LiveSession } from './live';

/*
 * A tool call as the page shows it, built the same way from the two places it arrives: the live
 * toolUse and toolResult events (folded by live.ts) and the toolUse and toolResult entries of a
 * reloaded transcript. Both halves share an `id`, and the result can sit on a later transcript page
 * than its call, so the halves are paired over the whole list held, never page by page.
 */

/** The hub's dispatch tool: its result names the session the call created or continued. */
export const dispatchTool = 'mcp__hub__dispatch_agent';

/** The hub's question tool: its result names the question it asked you. */
export const questionTool = 'mcp__hub__ask_user_question';

const hubPrefix = 'mcp__hub__';

export interface ToolOutcome {
  readonly ok: boolean;
  /** The result's text, already cut by the server (a reply tool's far later than any other's). */
  readonly output: string;
  readonly durationMs: number;
  /** Set only on a dispatch call's result. */
  readonly childSessionId?: string | undefined;
  /** Set only on a question call's result: the question it asked you. */
  readonly questionId?: string | undefined;
  /** Set only on a question tool's result that carried words for you instead of asking. */
  readonly discussFirst?: string | undefined;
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
   * The end of what the model is typing into the call right now, while it writes the call's input
   * (a file's content, a command, a brief). Live only: set by toolTyping events, gone once the whole
   * call or its result arrives, and never in a stored transcript.
   */
  readonly typing?: string | undefined;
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
        questionId: entry.questionId,
        discussFirst: entry.discussFirst,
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
 * Whether the agent is in a step Force send can stop: a tool call the page sees running, or a run
 * the server says is blocked in a hub tool (state `waiting`: wait_for_agents, ask_agent,
 * wait_for_checks, ask_user_question). The server's state is the second source because the call
 * itself reaches the page by two routes (the live events and the stored transcript), and a call
 * neither has yet shown (a page opened mid-wait) or the transcript reads as over would hide the
 * button while the agent sits in a call the server can stop (its abort signal ends the wait).
 */
export const hasStoppableStep = (
  session: Pick<SessionView, 'state'>,
  tool: ToolCall | null,
): boolean => tool !== null || session.state === 'waiting';

/**
 * A call's name and what it was called on, for the row: the tool's name (a hub tool without its
 * prefix) and the label with that name cut off its front, since the label often starts with it.
 */
export const toolWords = (call: ToolCall): { name: string; detail: string } => {
  const name = call.name.startsWith(hubPrefix) ? call.name.slice(hubPrefix.length) : call.name;
  const detail = call.label.startsWith(`${name} `) ? call.label.slice(name.length + 1) : call.label;
  return { name, detail: detail === name ? '' : detail };
};

/** The call's result is another agent's words, read as prose rather than as machine output. */
export const isReplyTool = (call: ToolCall): boolean =>
  (REPLY_TOOLS as ReadonlyArray<string>).includes(call.name);

/** One part of a reply tool's output: the line on how a run ended (empty when none), its reply. */
export interface ReplySection {
  readonly status: string;
  readonly reply: string;
}

/**
 * A reply tool's output in the parts it was written in. A report is the status line ("Session …:
 * finished. Ran 21.2 s, used …") then the closing reply after CLOSING_REPLY_MARKER, and a wait
 * joins several with blank lines, so the line just before each marker is that report's status and
 * the text up to it belongs to the reply before. Text with no marker (an answer to ask_agent, a
 * wait that only lists running agents) is one part with no status line.
 */
export const replySections = (output: string): Array<ReplySection> => {
  const [head = '', ...replies] = output.split(`\n${CLOSING_REPLY_MARKER}`);
  if (replies.length === 0) return [{ status: '', reply: output.trim() }];
  // a text's last line, which is the next report's status, and what comes before it
  const splitLast = (text: string): { before: string; status: string } => {
    const cut = text.lastIndexOf('\n');
    return cut === -1
      ? { before: '', status: text }
      : { before: text.slice(0, cut).trim(), status: text.slice(cut + 1) };
  };
  const first = splitLast(head);
  const sections: Array<ReplySection> =
    first.before === '' ? [] : [{ status: '', reply: first.before }];
  let { status } = first;
  for (const [at, text] of replies.entries()) {
    if (at === replies.length - 1) {
      sections.push({ status, reply: text.trim() });
    } else {
      const next = splitLast(text);
      sections.push({ status, reply: next.before });
      ({ status } = next);
    }
  }
  return sections;
};
