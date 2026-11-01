import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { outputMaxFor, TOOL_LABEL_MAX } from '../../../shared/validation/ToolEvent';
import type { ToolResult, ToolUse } from '../../../shared/validation/ToolEvent';

/*
 * The tool calls of a session's main conversation as toolUse and toolResult events
 * (shared/validation/ToolEvent.ts), made the same way from the live stream (createToolTracker,
 * claude/execute.ts) and from the stored transcript (sessions/transcript.ts), so a reload shows
 * exactly what the live view showed.
 *
 * Both read what the CLI wrote: the stream's assistant and user messages carry the same content
 * blocks and the same `timestamp` as the transcript entries the CLI stores for them (checked
 * against a live CLI run). `startedAt` is the timestamp of the entry holding the call, and
 * `durationMs` the time from it to the timestamp of the entry holding the result. A message with no
 * timestamp falls back to the hub's clock live and to the row's createdAt on reload, the one place
 * the two can differ.
 *
 * The dispatch tool (tools/dispatchAgent.ts) puts the session it handed the message to in its
 * result's `_meta` under CHILD_SESSION_META, which the model never reads. The CLI hands that back
 * on the stream as the user message's `tool_use_result._meta` and stores it in the transcript as
 * `mcpMeta._meta`, so the child's id is read from there and never parsed out of the text.
 */

export const DISPATCH_TOOL = 'mcp__hub__dispatch_agent';
export const CHILD_SESSION_META = 'hub/childSessionId';

const HUB_TOOL_PREFIX = 'mcp__hub__';

// The input fields a label is made from, each cut to LABEL_FIELD_MAX characters before use, so the
// stored transcript can hand over these fields alone, already cut, and give the same label.
export const LABEL_FIELDS = ['command', 'file_path', 'pattern', 'sessionId', 'agentId'] as const;
export const LABEL_FIELD_MAX = 4096;

// The first `max` characters (code points, as Postgres's left() counts them).
const cut = (text: string, max: number): string => {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join('');
};

const field = (input: Record<string, unknown>, key: (typeof LABEL_FIELDS)[number]): string => {
  const value = input[key];
  if (typeof value === 'string') return cut(value, LABEL_FIELD_MAX);
  if (typeof value === 'number') return String(value);
  return '';
};

const oneLine = (text: string): string => text.replaceAll(/\s+/g, ' ').trim();

// A path under the CLI's working directory, relative to it.
const relative = (path: string, cwd: string | null): string =>
  cwd !== null && cwd !== '' && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;

/*
 * The step a call is, on one line of at most TOOL_LABEL_MAX characters: Bash its command's first
 * line; Read, Edit and Write the file (relative to the CLI's working directory when under it); Grep
 * and Glob the pattern; a hub tool its short name and the session or agent its input names; any
 * other tool its name.
 */
// A hub tool's short name and the session or agent its input names, if it names one.
const hubLabel = (name: string, input: Record<string, unknown>): string => {
  const short = name.slice(HUB_TOOL_PREFIX.length);
  const sessionId = field(input, 'sessionId');
  if (sessionId !== '') return `${short} session ${sessionId}`;
  const agentId = field(input, 'agentId');
  return agentId === '' ? short : `${short} agent ${agentId}`;
};

const fullLabel = (name: string, input: Record<string, unknown>, cwd: string | null): string => {
  const withName = (detail: string): string => (detail === '' ? name : `${name} ${detail}`);
  if (name === 'Bash') return oneLine(field(input, 'command').split('\n')[0] ?? '') || name;
  if (name === 'Read' || name === 'Edit' || name === 'Write') {
    return withName(relative(field(input, 'file_path'), cwd));
  }
  if (name === 'Grep' || name === 'Glob') return withName(field(input, 'pattern'));
  if (name.startsWith(HUB_TOOL_PREFIX)) return hubLabel(name, input);
  return name;
};

export const toolLabel = (
  name: string,
  input: Record<string, unknown>,
  cwd: string | null,
): string => cut(oneLine(fullLabel(name, input, cwd)), TOOL_LABEL_MAX);

// A tool result's text: the string, or its text blocks one per line, cut to what the call's tool
// is given (outputMaxFor: another agent's reply is kept whole, any other output cut short).
export const toolOutput = (content: unknown, name: string | undefined): string => {
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .flatMap((block: unknown) =>
        typeof block === 'object' &&
        block !== null &&
        'type' in block &&
        block.type === 'text' &&
        'text' in block &&
        typeof block.text === 'string'
          ? [block.text]
          : [],
      )
      .join('\n');
  }
  return cut(text, outputMaxFor(name));
};

// Milliseconds from one ISO time to another; 0 when either is unreadable or they run backwards.
export const durationBetween = (from: string, to: string): number => {
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
};

// The child session a dispatch result's `_meta` names, if any.
export const childSessionOf = (meta: unknown): string | undefined => {
  if (typeof meta !== 'object' || meta === null || !(CHILD_SESSION_META in meta)) return undefined;
  const id: unknown = (meta as Record<string, unknown>)[CHILD_SESSION_META];
  return typeof id === 'string' ? id : undefined;
};

const metaOf = (toolUseResult: unknown): unknown =>
  typeof toolUseResult === 'object' && toolUseResult !== null && '_meta' in toolUseResult
    ? toolUseResult._meta
    : undefined;

// The CLI's write time of a stream message, which its transcript entry repeats.
const timestampOf = (message: object): string =>
  'timestamp' in message && typeof message.timestamp === 'string'
    ? message.timestamp
    : new Date().toISOString();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export interface ToolTracker {
  // takes every message of a turn's stream and ignores the ones that hold no tool call or result
  note: (message: SDKMessage) => void;
}

/*
 * One turn's tool events, live: a toolUse for each tool_use block of a main-loop assistant message,
 * a toolResult for each tool_result block of a main-loop user message. Messages of a subagent
 * (parent_tool_use_id set) and replays of earlier messages are left out. The working directory a
 * label is made relative to is the one the CLI reports in its init message.
 *
 * A call is announced first when its block starts streaming (the raw API event), by its name alone
 * and at the hub's clock, since its input has not been written yet: the model can spend tens of
 * seconds writing a long input (a dispatch brief), and the assistant message holding the call comes
 * only once the input is whole. That message announces it again under the same id with its label
 * and the CLI's time (shared/validation/SessionEvent.ts).
 */
export const createToolTracker = (emit: (event: ToolUse | ToolResult) => void): ToolTracker => {
  let cwd: string | null = null;
  const open = new Map<string, { name: string; startedAt: string }>();
  // a main-loop call whose block has just started: its name is known, its input not yet written
  const announceBegun = (event: Extract<SDKMessage, { type: 'stream_event' }>['event']): void => {
    if (event.type !== 'content_block_start' || event.content_block.type !== 'tool_use') return;
    const { id, name } = event.content_block;
    emit({
      type: 'toolUse',
      id,
      name,
      label: toolLabel(name, {}, cwd),
      startedAt: new Date().toISOString(),
    });
  };
  // each call of a main-loop assistant message, whole: its label, and the CLI's time for it
  const announceWhole = (message: Extract<SDKMessage, { type: 'assistant' }>): void => {
    const startedAt = timestampOf(message);
    for (const block of message.message.content) {
      if (block.type !== 'tool_use') continue;
      open.set(block.id, { name: block.name, startedAt });
      const input = isRecord(block.input) ? block.input : {};
      emit({
        type: 'toolUse',
        id: block.id,
        name: block.name,
        label: toolLabel(block.name, input, cwd),
        startedAt,
      });
    }
  };
  const note = (message: SDKMessage): void => {
    if (message.type === 'system' && message.subtype === 'init') {
      ({ cwd } = message);
      return;
    }
    if (message.type === 'stream_event') {
      if (message.parent_tool_use_id === null) announceBegun(message.event);
      return;
    }
    if (message.type === 'assistant') {
      if (message.parent_tool_use_id === null) announceWhole(message);
      return;
    }
    if (message.type !== 'user' || message.parent_tool_use_id !== null) return;
    if ('isReplay' in message) return;
    const { content } = message.message;
    if (!Array.isArray(content)) return;
    const endedAt = timestampOf(message);
    for (const block of content) {
      if (block.type !== 'tool_result') continue;
      const call = open.get(block.tool_use_id);
      open.delete(block.tool_use_id);
      const child =
        call?.name === DISPATCH_TOOL ? childSessionOf(metaOf(message.tool_use_result)) : undefined;
      emit({
        type: 'toolResult',
        id: block.tool_use_id,
        ok: block.is_error !== true,
        output: toolOutput(block.content, call?.name),
        durationMs: call === undefined ? 0 : durationBetween(call.startedAt, endedAt),
        ...(child === undefined ? {} : { childSessionId: child }),
      });
    }
  };
  return { note };
};
