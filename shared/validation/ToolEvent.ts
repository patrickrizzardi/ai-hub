import * as v from 'valibot';
import type { HubToolName } from './Claude';
import { REPLY_MAX_LENGTH } from './Run';

/*
 * One tool call of a session's main conversation, in two halves: the call (toolUse) and what it
 * returned (toolResult). The same shapes go out live on the session socket (SessionEvent.ts) and
 * come back in a reloaded transcript (Transcript.ts), so a client builds one view from either.
 *
 * toolUse      the agent called a tool. `id` is the SDK's tool_use id, which the result repeats.
 *              `name` is the tool's name as the CLI knows it (`Bash`, `Read`,
 *              `mcp__hub__dispatch_agent`). `label` is a one-line description of the step, at most
 *              TOOL_LABEL_MAX characters, made from the name and the input's key field (claude/
 *              toolEvents.ts): never the whole input. `startedAt` is when the CLI wrote the call,
 *              ISO.
 * toolResult   the tool answered. `ok` is false when the CLI marked the result an error. `output` is
 *              the result's text, cut at outputMaxFor(the call's name) characters: TOOL_OUTPUT_MAX
 *              for any tool's output, REPLY_OUTPUT_MAX for a hub tool that hands back another
 *              agent's words (REPLY_TOOLS). `durationMs` is the time from
 *              the call's `startedAt` to when the CLI wrote the result (0 when the call is unknown).
 *              `childSessionId` is set only on the result of the hub's dispatch tool
 *              (mcp__hub__dispatch_agent) that handed a message to a session: the session that call
 *              created or continued. `questionId` is set only on the result of the question tool
 *              (mcp__hub__ask_user_question) that asked the owner one: that question
 *              (SessionQuestion.ts), whose card the page shows in the place of the call.
 *              `discussFirst` is set only on the result of a question tool call (ask_user_question or
 *              plan_answer) that filled its discussFirst field: the agent's own words to the owner,
 *              which the page shows as the agent's reply in the place of the call. Such a call asked
 *              nothing, so it has no `questionId`.
 *
 * Calls inside a subagent (the Task tool's own conversation) are not included.
 */

export const TOOL_LABEL_MAX = 120;
export const TOOL_OUTPUT_MAX = 2048;

/*
 * A tool call's input as the model is still writing it, live only (SessionEvent.ts): `text` is the
 * end of the string field the model is typing right now (a file's content, a command, a dispatch
 * brief), cut to its last TOOL_TYPING_MAX characters and replacing any earlier one for the same
 * call `id`. It is never stored, so a reloaded transcript has no trace of it.
 */
export const TOOL_TYPING_MAX = 4000;

export interface ToolTyping {
  type: 'toolTyping';
  id: string;
  text: string;
}

/*
 * The hub tools whose result is another agent's words, which a person reads whole: wait_for_agents
 * and kill_agent hand back a dispatched agent's report (its closing reply, server/modules/claude/
 * tools/contract.ts reportText), ask_agent the answer its dispatcher wrote. The 2,048-character cut
 * suits machine output (a test log, a file) and would cut such a reply off before its end, where an
 * agent puts its done / not-done checklist. They are hub tool names the server owns, never input.
 */
export const REPLY_TOOLS: ReadonlyArray<HubToolName> = [
  'mcp__hub__ask_agent',
  'mcp__hub__kill_agent',
  'mcp__hub__wait_for_agents',
];

/*
 * The bound on a reply tool's output: four closing replies at the length a run's stored reply is cut
 * to (REPLY_MAX_LENGTH, the runs table), so a wait that hands back several full reports at once
 * reads whole, and an agent that writes megabytes still cannot put them into a transcript page.
 */
export const REPLY_OUTPUT_MAX = 4 * REPLY_MAX_LENGTH;

// How much of a tool's result the events and the transcript carry, by the call's name (undefined
// when the call is not known, which is cut like any tool).
export const outputMaxFor = (name: string | undefined): number =>
  name !== undefined && (REPLY_TOOLS as ReadonlyArray<string>).includes(name)
    ? REPLY_OUTPUT_MAX
    : TOOL_OUTPUT_MAX;

/*
 * The line a report puts in front of the agent's closing reply, after the line with how its run
 * ended and what it used (contract.ts reportText). The client splits a reply tool's output at it to
 * show the reply as the agent wrote it, under that status line.
 */
export const CLOSING_REPLY_MARKER = 'Its closing reply:\n';

export const ToolUseSchema = v.object({
  type: v.literal('toolUse'),
  id: v.string(),
  name: v.string(),
  label: v.string(),
  startedAt: v.string(),
});

export const ToolResultSchema = v.object({
  type: v.literal('toolResult'),
  id: v.string(),
  ok: v.boolean(),
  output: v.string(),
  durationMs: v.number(),
  childSessionId: v.optional(v.string()),
  questionId: v.optional(v.string()),
  discussFirst: v.optional(v.string()),
});

export type ToolUse = v.InferOutput<typeof ToolUseSchema>;
export type ToolResult = v.InferOutput<typeof ToolResultSchema>;
