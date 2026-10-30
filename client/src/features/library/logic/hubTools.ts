import { isHubTool } from '@shared/validation/Claude';
import type { ToolGroup } from '@shared/validation/ToolCatalog';

/** Why a hub tool's box cannot be ticked here: the org chart's lines grant it, nothing else does. */
export const hubToolLockTip =
  'These tools are injected automatically based on the org lines drawn from one agent to another. Change the lines in the org chart to change them.';

/** Whether an agent has the tool: a hub tool when the org lines grant it, any other when it is listed. */
export const isToolOn = (
  name: string,
  tools: ReadonlyArray<string>,
  granted: ReadonlyArray<string>,
): boolean => (isHubTool(name) ? granted : tools).includes(name);

/** How many catalog tools the agent has, as the Tools tab and its badge both show. */
export const attachedToolCount = (
  groups: ReadonlyArray<ToolGroup>,
  tools: ReadonlyArray<string>,
  granted: ReadonlyArray<string>,
): number =>
  groups.reduce(
    (sum, group) => sum + group.tools.filter((tool) => isToolOn(tool.name, tools, granted)).length,
    0,
  );
