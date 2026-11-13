import * as v from 'valibot';

/*
 * The tools an agent can be given, as GET /tools returns them, grouped the way the picker shows
 * them: built-in (the SDK's, claudeTools) or custom (the hub's own, hubTools), then by category.
 * Groups come in display order, built-in first; a tool is in exactly one group, and its `name` is
 * what an agent's `tools` list holds. There are no per-tool token costs: an agent's tool tokens
 * are one figure for the whole list (`toolsTokens`). The host access tools (hubAdminOnlyTools) are in
 * the catalog only for the hub admin user; every other user's catalog leaves them out.
 */

// A category's key; `label` is the text shown. A new category is a line here.
export const toolCategory = [
  'files',
  'shell',
  'web',
  'work',
  'hub',
  'library',
  'board',
  'planning',
  'git',
  'services',
  'host',
] as const;

export const ToolSchema = v.object({
  // the CLI name: what an agent's `tools` list holds and its prompt shows (`mcp__hub__ask_agent`)
  name: v.string(),
  // the friendly name the UI shows first ("Org Ask"); unique across the catalog
  label: v.string(),
  // what the tool does, one line
  description: v.string(),
});

export const ToolGroupSchema = v.object({
  source: v.picklist(['builtin', 'custom']),
  category: v.picklist(toolCategory),
  // "File access", "Shell", "Internet access", "Planning and notebooks", "Hub management",
  // "Library tools", "Task board", "Planning", "Git", "Services", "Host access"
  label: v.string(),
  tools: v.array(ToolSchema),
});

export const ToolCatalogSchema = v.object({
  groups: v.array(ToolGroupSchema),
});

export type Tool = v.InferOutput<typeof ToolSchema>;
export type ToolGroup = v.InferOutput<typeof ToolGroupSchema>;
export type ToolCatalog = v.InferOutput<typeof ToolCatalogSchema>;
