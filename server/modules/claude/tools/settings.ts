import type { HubSettingValues } from '../../../../shared/validation/HubSettings';

/*
 * The limits one run's hub tools work under, taken from the hub's settings (modules/settings/)
 * once, when the run's tools are built, so the timeout the CLI enforces, the one the wait tool's
 * description names and the one the wait itself keeps to are always the same number. A change to
 * the settings applies from the next run.
 *
 * toolTimeoutMs is the hub server's `timeout` (waitTimeoutSeconds), the cap the agent's CLI puts on
 * each hub tool call; wait_for_agents answers WAIT_MARGIN_MS before it, so the agent always gets
 * the hub's "still running" answer rather than the CLI's timeout error.
 */

export const WAIT_MARGIN_MS = 3_000;

export interface HubToolLimits {
  // the CLI's cap on one hub tool call
  toolTimeoutMs: number;
  // the longest a hub tool that waits (wait_for_agents, stop_agent, ask_agent, ask_user_question,
  // wait_for_checks, services_start) blocks before it answers with what is still going on
  waitMs: number;
}

export const hubToolLimits = ({ waitTimeoutSeconds }: HubSettingValues): HubToolLimits => {
  const toolTimeoutMs = waitTimeoutSeconds * 1000;
  return { toolTimeoutMs, waitMs: toolTimeoutMs - WAIT_MARGIN_MS };
};
