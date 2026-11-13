import type { HubSuggestionStatus, HubSuggestionView } from '@shared/validation/HubSuggestion';

/* The Hub suggestions tab's pure parts: what it counts, who it names, and which project a card defaults to. */

export const suggestionFilters: ReadonlyArray<{
  readonly status: HubSuggestionStatus;
  readonly label: string;
}> = [
  { status: 'open', label: 'Open' },
  { status: 'filed', label: 'Filed' },
  { status: 'archived', label: 'Archived' },
];

/** How many suggestions are in each status. */
export const suggestionCounts = (
  list: ReadonlyArray<HubSuggestionView>,
): Record<HubSuggestionStatus, number> => ({
  open: list.filter((one) => one.status === 'open').length,
  filed: list.filter((one) => one.status === 'filed').length,
  archived: list.filter((one) => one.status === 'archived').length,
});

/** The status the address names, Open when it names none or a word that is no status. */
export const filterOf = (word: string | null): HubSuggestionStatus =>
  suggestionFilters.find((one) => one.status === word)?.status ?? 'open';

interface Named {
  readonly id: number;
  readonly name: string;
}

/** Who suggested it: the agent's name, or "a deleted agent". */
export const suggestedBy = (
  suggestion: HubSuggestionView,
  agents: ReadonlyArray<Named> | undefined,
): string =>
  (suggestion.agentId === null
    ? undefined
    : agents?.find((agent) => agent.id === suggestion.agentId)?.name) ?? 'a deleted agent';

/** The hub tool as an agent calls it: `record_lesson` for `mcp__hub__record_lesson`. */
export const toolName = (targetTool: string): string => targetTool.replace(/^mcp__hub__/, '');

/** The project a card defaults to: the one named ai-hub, as a select value, or none. */
export const defaultProject = (projects: ReadonlyArray<Named> | undefined): string | undefined => {
  const hub = projects?.find((project) => project.name === 'ai-hub');
  return hub === undefined ? undefined : String(hub.id);
};
