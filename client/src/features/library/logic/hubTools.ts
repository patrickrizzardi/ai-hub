import {
  hubToolGrantPath,
  isAlwaysOnClaudeTool,
  isCiDerivedOn,
  isProofDerivedOn,
  isGitKitDefaultOn,
} from '@shared/validation/Claude';
import type { Tool, ToolGroup } from '@shared/validation/ToolCatalog';
import type { BoardToolReason } from '@shared/validation/Board';

/** Why a line-granted hub tool's box cannot be ticked here: the org chart's lines grant it, nothing else does. */
export const hubToolLockTip =
  'These tools are injected automatically based on the org lines drawn from one agent to another. Change the lines in the org chart to change them.';

/** Why a cleanup-session hub tool's box cannot be ticked here: only a notes cleanup session is served it. */
export const cleanupSessionLockTip =
  'Served only in a notes cleanup session you start from the Notes page; no setting here grants it.';

/** Whether the Tools tab cannot grant the hub tool: the org lines or a cleanup session do, never the tab. */
export const isGrantLockedHubTool = (name: string): boolean => {
  const path = hubToolGrantPath(name);
  return path === 'lines' || path === 'cleanup-session';
};

/** The tip for a grant-locked hub tool, by how it is granted. */
export const grantLockTip = (name: string): string =>
  hubToolGrantPath(name) === 'cleanup-session' ? cleanupSessionLockTip : hubToolLockTip;

/** What an attach-granted hub tool's details add: ticking it here is what grants it. */
export const attachedHubToolHint = 'Granted by attaching it here, whatever the org lines.';

/** Why a git kit tool's box cannot be unticked: the agent holds Edit, Write or Bash, which gives it the kit. */
export const gitKitLockTip =
  'On by default for an agent that has Edit, Write or Bash, so it can work in a worktree and push its branch. Remove those tools to turn it off.';

export const ciDerivedLockTip =
  'On for an agent that has ci_runs or pr_checks, so it can read why a CI job failed and follow a run until it ends. Remove those tools to turn it off.';

export const proofDerivedLockTip =
  'On for an agent that has pr_read or pr_checks, so it can read which front-end features of a pull request were not driven. Remove those tools to turn it off.';

export const alwaysOnToolLockTip =
  'Always on: any agent that holds a tool needs Read to open a tool result saved to a file.';

/**
 * The CLI name to show beside a tool's label so the owner can match it to a prompt; none when the
 * label is the name (the built-in tools), which would only repeat it.
 */
export const toolDetail = (tool: Tool): string | undefined =>
  tool.label === tool.name ? undefined : tool.name;

/** The hub tools the agent's board settings hold, by tool name, and which setting holds each. */
export type HeldTools = ReadonlyMap<string, BoardToolReason>;

/**
 * Whether an agent has the tool: a line-granted hub tool when the org lines grant it, a
 * cleanup-session one never (no setting grants it), any other (an attach-granted hub tool
 * included) when it is listed. A git kit tool is also on for an agent whose list holds Edit, Write
 * or Bash, ci_logs, watch_run and wait_for_run for one whose list names ci_runs or pr_checks, and pr_proof for one whose list names pr_read or pr_checks.
 */
export const isToolOn = (
  name: string,
  tools: ReadonlyArray<string>,
  granted: ReadonlyArray<string>,
  held: HeldTools,
): boolean => {
  const path = hubToolGrantPath(name);
  if (path === 'cleanup-session') return false;
  return (
    isAlwaysOnClaudeTool(name) ||
    held.has(name) ||
    isGitKitDefaultOn(name, tools) ||
    isCiDerivedOn(name, tools) ||
    isProofDerivedOn(name, tools) ||
    (path === 'lines' ? granted : tools).includes(name)
  );
};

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
