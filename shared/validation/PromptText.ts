import * as v from 'valibot';
import { contextItemKind } from './ContextBreakdown';

/*
 * The text behind an agent's context breakdown, as GET /api/v1/agents/:id/prompt returns it: the
 * breakdown's items (ContextBreakdown.ts) in the same order, each with the same kind, label and
 * tokens, plus the text the hub holds for it. It is a read of its own because the text is large and
 * changes only when the owner edits something, so the agent's GET and the "row updated" messages
 * stay lean.
 *
 * `text` is what the model is sent for the item, exactly, for the items the hub writes or stores:
 * 'hub', 'agent', 'runbooks', 'rules', 'lineContext' and 'notes' (the system prompt's parts, each wrapped in
 * the XML tag that names it, which joined by a blank line are the system prompt), and 'hubTools'
 * (each tool's name, description and input schema as a run serves them to the CLI). 'tools' holds the agent's built-in tool names, one per
 * line, or null when it has none: the schemas behind them belong to the Claude Code CLI. 'cli' and
 * 'environment' have no text (null): the CLI writes them, and the hub only counts them.
 *
 * `note` says what is not shown or what an estimate assumes: the breakdown item's own note, except
 * for 'tools', whose note says why only the names are shown.
 */
export const PromptItemSchema = v.object({
  kind: v.picklist(contextItemKind),
  label: v.string(),
  // the breakdown item's count, null while unmeasured
  tokens: v.nullable(v.number()),
  text: v.nullable(v.string()),
  note: v.optional(v.string()),
});

export const PromptTextSchema = v.object({
  items: v.array(PromptItemSchema),
});

export type PromptItem = v.InferOutput<typeof PromptItemSchema>;
export type PromptText = v.InferOutput<typeof PromptTextSchema>;
