/*
 * The limits every hub tool call runs under, one value for all agents and all users. Read from the
 * environment on every call, so a test or an operator can change one without a restart; compose.yml
 * passes them from the root .env. A hub settings page stored in the database is to replace this
 * reader (.claude/plans/parked.md, "The most agents running at once and the tool timeout are set in
 * the environment"); everything that needs a limit asks here, so only this file changes then.
 *
 * HUB_MAX_RUNNING_SESSIONS (default 8): how many of one user's sessions may have a run going at
 * once, counted across every session of theirs, the ones the user started included. At the limit a
 * dispatch that would start another run is refused, so the dispatcher can sequence its work. The
 * user's own messages are never refused.
 *
 * HUB_TOOL_TIMEOUT_SECONDS (default 1800, 30 minutes; at least 5): the longest any hub tool call
 * may take. It is the hub server's `timeout`, the cap the agent's CLI enforces on each call, and the
 * same number bounds wait_for_agents: the wait answers WAIT_MARGIN_MS before the cap, so the
 * agent always gets the hub's "still running" answer rather than the CLI's timeout error.
 *
 * A value that is not a whole number in range is ignored, with a warning, and the default holds.
 */

const DEFAULT_MAX_RUNNING_SESSIONS = 8;
const DEFAULT_TOOL_TIMEOUT_SECONDS = 30 * 60;
const MIN_TOOL_TIMEOUT_SECONDS = 5;
export const WAIT_MARGIN_MS = 3_000;

export interface HubToolSettings {
  maxRunningSessions: number;
  // the CLI's cap on one hub tool call
  toolTimeoutMs: number;
  // the longest wait_for_agents blocks before it answers with what is still running
  waitMs: number;
}

const warned = new Set<string>();

const wholeNumber = (name: string, fallback: number, min: number): number => {
  const raw = Bun.env[name]?.trim() ?? '';
  if (raw === '') return fallback;
  const value = Number(raw);
  if (Number.isSafeInteger(value) && value >= min) return value;
  if (!warned.has(`${name}=${raw}`)) {
    warned.add(`${name}=${raw}`);
    console.warn(`${name} must be a whole number of at least ${min}; using ${fallback}`);
  }
  return fallback;
};

export const hubToolSettings = (): HubToolSettings => {
  const timeoutSeconds = wholeNumber(
    'HUB_TOOL_TIMEOUT_SECONDS',
    DEFAULT_TOOL_TIMEOUT_SECONDS,
    MIN_TOOL_TIMEOUT_SECONDS,
  );
  const toolTimeoutMs = timeoutSeconds * 1000;
  return {
    maxRunningSessions: wholeNumber('HUB_MAX_RUNNING_SESSIONS', DEFAULT_MAX_RUNNING_SESSIONS, 1),
    toolTimeoutMs,
    waitMs: toolTimeoutMs - WAIT_MARGIN_MS,
  };
};
