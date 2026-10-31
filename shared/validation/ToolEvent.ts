import * as v from 'valibot';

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
 *              the result's text, cut at TOOL_OUTPUT_MAX characters. `durationMs` is the time from
 *              the call's `startedAt` to when the CLI wrote the result (0 when the call is unknown).
 *              `childSessionId` is set only on the result of the hub's dispatch tool
 *              (mcp__hub__dispatch_agent) that handed a message to a session: the session that call
 *              created or continued.
 *
 * Calls inside a subagent (the Task tool's own conversation) are not included.
 */

export const TOOL_LABEL_MAX = 120;
export const TOOL_OUTPUT_MAX = 2048;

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
});

export type ToolUse = v.InferOutput<typeof ToolUseSchema>;
export type ToolResult = v.InferOutput<typeof ToolResultSchema>;
