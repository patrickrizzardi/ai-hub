import { join } from 'node:path';

/*
 * The settings of the idle watch (hub-run guard, hub-wait), read from the environment so a test can
 * shrink the five minutes to milliseconds. The defaults are the ones agents live with; nothing in
 * the hub sets these variables. A variable that is set to something that is not a positive number
 * stops the program with an error naming it, since a silent default would hide a typo.
 */

export interface IdleConfig {
  // how long a process tree must be idle before it is reported
  idleMs: number;
  // how often the tree is sampled
  pollMs: number;
  // a tree using at least this share of one core (in percent) is not idle
  cpuPercent: number;
  // how long a stopped tree gets to exit on SIGTERM before SIGKILL
  stopGraceMs: number;
  // where the per-process state is kept
  stateDir: string;
}

const DEFAULT_IDLE_SECONDS = 300;
const DEFAULT_POLL_MS = 2000;
const DEFAULT_CPU_PERCENT = 1;
const DEFAULT_STOP_GRACE_MS = 2000;

const positiveNumber = (env: NodeJS.ProcessEnv, name: string, fallback: number): number => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number, got "${raw}"`);
  }
  return parsed;
};

export const readConfig = (env: NodeJS.ProcessEnv = process.env): IdleConfig => ({
  idleMs: positiveNumber(env, 'HUB_IDLE_SECONDS', DEFAULT_IDLE_SECONDS) * 1000,
  pollMs: positiveNumber(env, 'HUB_IDLE_POLL_MS', DEFAULT_POLL_MS),
  cpuPercent: positiveNumber(env, 'HUB_IDLE_CPU_PERCENT', DEFAULT_CPU_PERCENT),
  stopGraceMs: positiveNumber(env, 'HUB_IDLE_STOP_GRACE_MS', DEFAULT_STOP_GRACE_MS),
  stateDir: env['HUB_IDLE_STATE_DIR'] ?? join(env['TMPDIR'] ?? '/tmp', 'hub-idle'),
});
