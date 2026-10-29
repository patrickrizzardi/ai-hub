import * as v from 'valibot';

/*
 * What an agent sends the model before its conversation starts, as the agent's GET returns it:
 * each piece with its kind and token count, in the order it is sent, and a running total.
 *
 * A count is null while something it is made of has not been measured yet (a rule just saved, a
 * measuring that failed); it is never reported as 0. `complete` is false then, and every total
 * (`upFrontTokens`, `runningTokens`, `onDemand.tokens`) covers the measured items only, so it is a
 * lower bound.
 */

// What an item is: the agent's tool schemas, the CLI's own system line, a block of hub text, the
// agent's definition, the runbook index, the always-on rules, and the CLI's environment block.
export const contextItemKind = [
  'tools',
  'cli',
  'hub',
  'agent',
  'runbooks',
  'rules',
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
});

export type ContextItem = v.InferOutput<typeof ContextItemSchema>;
export type ContextEntry = v.InferOutput<typeof ContextEntrySchema>;
export type OnDemandRule = v.InferOutput<typeof OnDemandRuleSchema>;
export type ContextBreakdown = v.InferOutput<typeof ContextBreakdownSchema>;
