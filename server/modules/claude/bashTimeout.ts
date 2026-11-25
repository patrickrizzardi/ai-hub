import type { HubSettingValues } from '../../../shared/validation/HubSettings';

/*
 * The time limit of one Bash call in an agent's CLI, taken from the hub's waitTimeoutSeconds
 * setting (the same number the hub's own tools work under, tools/settings.ts) when the run starts,
 * so a change applies from the next run. The CLI reads BASH_DEFAULT_TIMEOUT_MS (a call that names no
 * timeout) and BASH_MAX_TIMEOUT_MS (the most a call may ask for) from its environment; both are set
 * to the one number, so a foreground wait of up to waitTimeoutSeconds is neither cut short by the
 * CLI's own 2 minutes nor needs the agent to ask for more. Merged over the hub's environment for the
 * launch in execute.ts, so no project secret or service variable replaces them.
 */
export const bashTimeoutEnv = ({
  waitTimeoutSeconds,
}: HubSettingValues): Record<string, string> => {
  const timeoutMs = String(waitTimeoutSeconds * 1000);
  return { BASH_DEFAULT_TIMEOUT_MS: timeoutMs, BASH_MAX_TIMEOUT_MS: timeoutMs };
};
