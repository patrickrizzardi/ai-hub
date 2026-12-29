import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  outputMaxFor,
  TOOL_LABEL_MAX,
  TOOL_TYPING_MAX,
} from '../../../shared/validation/ToolEvent';
import type { ToolResult, ToolTyping, ToolUse } from '../../../shared/validation/ToolEvent';
import { DISCUSS_FIRST_MAX } from '../../../shared/validation/SessionQuestion';
import { typedText } from './typedText';
import type { Redactor } from '../secrets/redact';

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

// The same way, the share_image tool (tools/shareImage.ts) puts the id of the image it stored under
// SHARED_IMAGE_META, which a reloaded transcript reads to show the image under that call
// (sessions/transcript.ts).
export const SHARE_IMAGE_TOOL = 'mcp__hub__share_image';
export const SHARED_IMAGE_META = 'hub/imageId';

// And share_file (tools/shareFile.ts) puts the id of the file it stored under SHARED_FILE_META,
// which a reloaded transcript reads the same way.
export const SHARE_FILE_TOOL = 'mcp__hub__share_file';
export const SHARED_FILE_META = 'hub/fileId';

// And the question tool (tools/askUserQuestion.ts) puts the id of the question it asked the owner
// under QUESTION_META, which a result carries on as `questionId`, live and reloaded, so the page
// shows that question's card in the place of the call.
export const ASK_USER_TOOL = 'mcp__hub__ask_user_question';
export const QUESTION_META = 'hub/questionId';

const PLAN_ANSWER_TOOL = 'mcp__hub__plan_answer';
export const DISCUSS_META = 'hub/discussFirst';
export const isDiscussTool = (name: string | undefined): boolean =>
  name === ASK_USER_TOOL || name === PLAN_ANSWER_TOOL;

const HUB_TOOL_PREFIX = 'mcp__hub__';

// The input fields a label is made from, each scrubbed of the user's secret values and then cut to
// LABEL_FIELD_MAX characters before use (Redactor.cut), so the stored transcript can hand over
// these fields alone, already cut in SQL to LABEL_FIELD_MAX + the redactor's reach + 1, and give
// the same label.
export const LABEL_FIELDS = [
  'command',
  'file_path',
  'pattern',
  'sessionId',
  'agentId',
  'projectId',
] as const;
export const LABEL_FIELD_MAX = 4096;

// The first `max` characters (code points, as Postgres's left() counts them).
const cut = (text: string, max: number): string => {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join('');
};

type Fields = Record<string, unknown>;

const fieldOf =
  (input: Fields, redactor: Redactor) =>
  (key: (typeof LABEL_FIELDS)[number]): string => {
    const value = input[key];
    if (typeof value === 'string') return redactor.cut(value, LABEL_FIELD_MAX);
    if (typeof value === 'number') return String(value);
    return '';
  };

type Field = ReturnType<typeof fieldOf>;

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
const hubLabel = (name: string, field: Field): string => {
  const short = name.slice(HUB_TOOL_PREFIX.length);
  const sessionId = field('sessionId');
  if (sessionId !== '') return `${short} session ${sessionId}`;
  const agentId = field('agentId');
  if (agentId !== '') return `${short} agent ${agentId}`;
  // change_project's destination; a move to no project names none
  const projectId = short === 'change_project' ? field('projectId') : '';
  return projectId === '' ? short : `${short} project ${projectId}`;
};

const fullLabel = (name: string, field: Field, cwd: string | null): string => {
  const withName = (detail: string): string => (detail === '' ? name : `${name} ${detail}`);
  if (name === 'Bash') return oneLine(field('command').split('\n')[0] ?? '') || name;
  if (name === 'Read' || name === 'Edit' || name === 'Write') {
    return withName(relative(field('file_path'), cwd));
  }
  if (name === 'Grep' || name === 'Glob') return withName(field('pattern'));
  if (name.startsWith(HUB_TOOL_PREFIX)) return hubLabel(name, field);
  return name;
};

// The label's fields are scrubbed before anything cuts them; the label is cut from the scrubbed text.
export const toolLabel = (
  name: string,
  input: Fields,
  cwd: string | null,
  redactor: Redactor,
): string => cut(oneLine(fullLabel(name, fieldOf(input, redactor), cwd)), TOOL_LABEL_MAX);

// A tool result's text: the string, or its text blocks one per line, scrubbed and then cut to what
// the call's tool is given (outputMaxFor: another agent's reply is kept whole, any other output cut
// short). The transcript cuts the same way from the text SQL cut to the max + reach + 1.
export const toolOutput = (
  content: unknown,
  name: string | undefined,
  redactor: Redactor,
): string => {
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
  return redactor.cut(text, outputMaxFor(name));
};

// Milliseconds from one ISO time to another; 0 when either is unreadable or they run backwards.
export const durationBetween = (from: string, to: string): number => {
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
};

// The string a result's `_meta` holds under `key`, if any.
const metaString = (meta: unknown, key: string): string | undefined => {
  if (typeof meta !== 'object' || meta === null || !(key in meta)) return undefined;
  const value: unknown = (meta as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
};

// The child session a dispatch result's `_meta` names, if any.
export const childSessionOf = (meta: unknown): string | undefined =>
  metaString(meta, CHILD_SESSION_META);

// What a hub tool's result names in its `_meta`: a dispatch's session, a question tool's question.
const linksOf = (
  name: string | undefined,
  meta: unknown,
  redactor: Redactor,
): { childSessionId?: string; questionId?: string; discussFirst?: string } => {
  const child = name === DISPATCH_TOOL ? childSessionOf(meta) : undefined;
  if (child !== undefined) return { childSessionId: child };
  const discussion = isDiscussTool(name) ? metaString(meta, DISCUSS_META) : undefined;
  if (discussion !== undefined) {
    return { discussFirst: redactor.cut(discussion, DISCUSS_FIRST_MAX) };
  }
  const question = name === ASK_USER_TOOL ? metaString(meta, QUESTION_META) : undefined;
  return question === undefined ? {} : { questionId: question };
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

/*
 * Sees each call of the main conversation with its whole input, and each result: what the live work
 * data's presence is made from (liveWork/ingest.ts). `call` runs when the assistant message holding
 * the call arrives, before the tool runs. Both are fire-and-forget: a throw is not caught here, so
 * an observer must not throw.
 */
export interface ToolObserver {
  call: (name: string, id: string, input: unknown) => void;
  result: (id: string) => void;
}

export interface ToolTracker {
  // takes every message of a turn's stream and ignores the ones that hold no tool call or result
  note: (message: SDKMessage) => void;
}

const TYPING_INTERVAL_MS = 250;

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
 *
 * Between the two, the pieces of the input the stream delivers are joined per call and the text the
 * model is typing (typedText.ts) goes out as a toolTyping, its last TOOL_TYPING_MAX characters, at
 * most once per TYPING_INTERVAL_MS and only when it changed. The limit is a leading edge: the
 * model's last moments before a pause can wait for its next piece or for the whole call, which
 * takes the place of any toolTyping. `now` is the clock, a parameter so a test moves it.
 *
 * Every label, output and preview is scrubbed of the user's secret values (`redactor`) before it
 * is cut. A preview is the whole typed text scrubbed, less a tail that may be where a value starts
 * (Redactor.settled), so a value being typed never shows in part; the whole call shows it scrubbed.
 */
export const createToolTracker = (
  emit: (event: ToolUse | ToolResult | ToolTyping) => void,
  redactor: Redactor,
  now: () => number = Date.now,
  observer?: ToolObserver,
): ToolTracker => {
  let cwd: string | null = null;
  const open = new Map<string, { name: string; startedAt: string }>();
  // calls whose input is being written, by the index of their content block in the model's message
  const typing = new Map<
    number,
    { id: string; json: string; sentAt: number; sent: string | null }
  >();
  const noteTyping = (event: Extract<SDKMessage, { type: 'stream_event' }>['event']): void => {
    if (event.type === 'message_start') {
      typing.clear();
    } else if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
      typing.set(event.index, { id: event.content_block.id, json: '', sentAt: 0, sent: null });
    } else if (event.type === 'content_block_stop') {
      typing.delete(event.index);
    } else if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta') {
      const call = typing.get(event.index);
      if (call === undefined) return;
      call.json += event.delta.partial_json;
      const at = now();
      if (at - call.sentAt < TYPING_INTERVAL_MS) return;
      const typed = typedText(call.json);
      if (typed === null) return;
      const text = redactor.settled(typed);
      const tail = text.length > TOOL_TYPING_MAX ? text.slice(-TOOL_TYPING_MAX) : text;
      if (tail === call.sent) return;
      call.sentAt = at;
      call.sent = tail;
      emit({ type: 'toolTyping', id: call.id, text: tail });
    }
  };
  // a main-loop call whose block has just started: its name is known, its input not yet written
  const announceBegun = (event: Extract<SDKMessage, { type: 'stream_event' }>['event']): void => {
    if (event.type !== 'content_block_start' || event.content_block.type !== 'tool_use') return;
    const { id, name } = event.content_block;
    emit({
      type: 'toolUse',
      id,
      name,
      label: toolLabel(name, {}, cwd, redactor),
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
      observer?.call(block.name, block.id, input);
      emit({
        type: 'toolUse',
        id: block.id,
        name: block.name,
        label: toolLabel(block.name, input, cwd, redactor),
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
      if (message.parent_tool_use_id === null) {
        announceBegun(message.event);
        noteTyping(message.event);
      }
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
      observer?.result(block.tool_use_id);
      emit({
        type: 'toolResult',
        id: block.tool_use_id,
        ok: block.is_error !== true,
        output: toolOutput(block.content, call?.name, redactor),
        durationMs: call === undefined ? 0 : durationBetween(call.startedAt, endedAt),
        ...linksOf(call?.name, metaOf(message.tool_use_result), redactor),
      });
    }
  };
  return { note };
};
