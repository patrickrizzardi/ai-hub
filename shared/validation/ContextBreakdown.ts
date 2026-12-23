import * as v from 'valibot';

/*
 * What an agent sends the model before its conversation starts, as the agent's GET returns it:
 * each piece with its kind and token count, in the order it is sent, and a running total.
 *
 * A count is null while something it is made of has not been measured yet (a rule just saved, a
 * measuring that failed); it is never reported as 0. `complete` is false then, and every total
 * (`upFrontTokens`, `runningTokens`, `onDemand.tokens`) covers the measured items only, so it is a
 * lower bound.
 *
 * The items carry counts and no text (only `lineContext` carries text here); the text behind each
 * item is a read of its own, PromptText.ts.
 */

// What an item is: the agent's tool schemas, the hub's own tools' schemas, the CLI's own system
// line, a block of hub text, the agent's definition, the runbook index, the always-on rules, a block
// of org chart line context, the always-on notes (the private ones and the shared ones are an item
// each), and the CLI's environment block.
export const contextItemKind = [
  'tools',
  'hubTools',
  'mcpTools',
  'cli',
  'hub',
  'agent',
  'runbooks',
  'rules',
  'lineContext',
  'notes',
  'environment',
] as const;

// One runbook or rule inside an item, with the stored count it contributes.
export const ContextEntrySchema = v.object({
  id: v.number(),
  name: v.string(),
  tokens: v.nullable(v.number()),
});

export const ContextItemSchema = v.object({
  kind: v.picklist(contextItemKind),
  label: v.string(),
  // everything this item adds to the request, its own introduction and the separators joining it
  // to the item before it included, so `entries` can sum to less than this
  tokens: v.nullable(v.number()),
  // the measured items up to and including this one
  runningTokens: v.number(),
  // the runbooks or rules inside it, in the order sent
  entries: v.optional(v.array(ContextEntrySchema)),
  // what an estimate in this item assumes
  note: v.optional(v.string()),
  deferred: v.optional(v.boolean()),
});

// A rule that is sent only when it is triggered, so it is not in `upFrontTokens`.
export const OnDemandRuleSchema = v.object({
  id: v.number(),
  name: v.string(),
  trigger: v.picklist(['GLOB', 'RELEVANCE']),
  // GLOB rules only: the patterns that bring it in
  globs: v.optional(v.array(v.string())),
  // what one injection of this rule adds, the framing the CLI puts around it included
  tokens: v.nullable(v.number()),
});

/*
 * Text the hub adds to the conversation each time something happens, outside the owner's control,
 * so not in `upFrontTokens`: what one use adds. interruptNote: the note in front of a message that
 * interrupted the agent (sessions/interruptNote.ts). wakeUp, for an agent with the dispatch tool:
 * the fixed text around the report of a session it dispatched (sessions/hubMessage.ts); the report
 * itself (the agent's closing reply, the hub's figures and, for a session with a large context, the
 * hub's note on it) comes on top. question, for the same agent: the fixed text around a question
 * an agent it dispatched asks it, sent as a message when it is not in a wait that returns it
 * (sessions/hubMessage.ts); the question itself comes on top. runNudge and contextNudge,
 * while the setting that sends each is on: the hub's message asking the agent to finish its step
 * and report, sent into a running run (sessions/hubMessage.ts, claude/runWatch.ts).
 */
export const PerUseItemSchema = v.object({
  kind: v.picklist(['interruptNote', 'wakeUp', 'question', 'runNudge', 'contextNudge']),
  label: v.string(),
  tokens: v.nullable(v.number()),
  note: v.string(),
});

/*
 * One block of the hub's text about the agent's place in the org chart (claude/context/lineContext.ts),
 * sent in the system prompt. `kind` names the block (the key it is registered under in lineContext.ts's BLOCKS, such as
 * 'owner' or 'delegate'), `title` is what a UI
 * labels it with, `text` is the block's markdown body as stored (a block stored before the prompt
 * wrapped its parts in tags may begin with a `## <title>` line, which the prompt leaves out), and
 * `tokens` is that stored text measured on its own (null when the measuring failed). The model reads
 * the body inside the block's tag, wrapped when the prompt is composed; the matching item's
 * `tokens` counts that, with the wrapper and the separator joining it to the part before it.
 * A session stores the blocks it was last given (sessions.lineContext), so a session's breakdown
 * shows what it was sent with its latest message, not what the chart says now.
 */
export const LineContextBlockSchema = v.object({
  kind: v.string(),
  title: v.string(),
  text: v.string(),
  tokens: v.nullable(v.number()),
});

export const ContextBreakdownSchema = v.object({
  // the total of the items: what the prompt cache holds before the first message
  upFrontTokens: v.number(),
  // false while any item is still null
  complete: v.boolean(),
  items: v.array(ContextItemSchema),
  // the worst case beyond the total: every triggered rule injected, each on its own
  onDemand: v.object({
    tokens: v.number(),
    complete: v.boolean(),
    rules: v.array(OnDemandRuleSchema),
  }),
  perUse: v.array(PerUseItemSchema),
  // the org chart blocks in the system prompt, with their text; each is also an item of kind
  // 'lineContext', which counts them in the totals
  lineContext: v.array(LineContextBlockSchema),
});

export type ContextItem = v.InferOutput<typeof ContextItemSchema>;
export type ContextEntry = v.InferOutput<typeof ContextEntrySchema>;
export type OnDemandRule = v.InferOutput<typeof OnDemandRuleSchema>;
export type LineContextBlock = v.InferOutput<typeof LineContextBlockSchema>;
export type PerUseItem = v.InferOutput<typeof PerUseItemSchema>;
export type ContextBreakdown = v.InferOutput<typeof ContextBreakdownSchema>;
