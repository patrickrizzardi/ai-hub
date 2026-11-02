import { isLineGrantedHubTool } from '@shared/validation/Claude';
import type { Tool, ToolGroup } from '@shared/validation/ToolCatalog';

/** Why a line-granted hub tool's box cannot be ticked here: the org chart's lines grant it, nothing else does. */
export const hubToolLockTip =
  'These tools are injected automatically based on the org lines drawn from one agent to another. Change the lines in the org chart to change them.';

/** What an attach-granted hub tool's details add: ticking it here is what grants it. */
export const attachedHubToolHint = 'Granted by attaching it here, whatever the org lines.';

/**
 * The CLI name to show beside a tool's label so the owner can match it to a prompt; none when the
 * label is the name (the built-in tools), which would only repeat it.
 */
export const toolDetail = (tool: Tool): string | undefined =>
  tool.label === tool.name ? undefined : tool.name;

/** The hub tools the agent's board settings hold, by tool name, and which setting holds each. */
export type HeldTools = ReadonlyMap<string, 'scope' | 'grants'>;

/**
 * Whether an agent has the tool: a line-granted hub tool when the org lines grant it, any other
 * (an attach-granted hub tool included) when it is listed.
 */
export const isToolOn = (
  name: string,
  tools: ReadonlyArray<string>,
  granted: ReadonlyArray<string>,
  held: HeldTools,
): boolean => held.has(name) || (isLineGrantedHubTool(name) ? granted : tools).includes(name);

/** How many catalog tools the agent has, as the Tools tab and its badge both show. */
export const attachedToolCount = (
  groups: ReadonlyArray<ToolGroup>,
  tools: ReadonlyArray<string>,
  granted: ReadonlyArray<string>,
  held: HeldTools,
): number =>
  groups.reduce(
    (sum, group) =>
      sum + group.tools.filter((tool) => isToolOn(tool.name, tools, granted, held)).length,
    0,
  );
