import { describe, expect, test } from 'bun:test';
import { fakeClock } from '../../test/fakeClock';
import type { ContainerState, Daemon } from './daemon';
import { hasStaleHealthCheck, waitHealthy } from './containers';
import { STARTING_CEILING_MS } from './definition';
import { registry } from './registry';

/*
 * waitHealthy (containers.ts) against a daemon that answers a scripted list of container states,
 * one per inspect, the last repeating, on the module's fake clock.
 */

const WINDOW_MS = 60_000;
const POLL_MS = 1000;

const container = (over: Partial<ContainerState>): ContainerState => ({
  id: 'id',
  name: 'hub-svc-postgres-key',
  status: 'running',
  health: 'starting',
  healthStartPeriodMs: STARTING_CEILING_MS,
  healthTest: null,
  dataInVolume: false,
  startedAt: 0,
  labels: {},
  env: {},
  ...over,
});

const waitOn = async (
  script: ReadonlyArray<Partial<ContainerState>>,
): Promise<{ result: ContainerState | Error; inspects: number; waitedMs: number }> => {
  const clock = fakeClock();
  let inspects = 0;
  const daemon = {
    inspectContainer: async () => {
      const state = script[Math.min(inspects, script.length - 1)] ?? {};
      inspects += 1;
      return Promise.resolve(container(state));
    },
  } as unknown as Daemon;
  const waiting = waitHealthy(daemon, 'hub-svc-postgres-key', {
    clock,
    pollMs: POLL_MS,
    signal: new AbortController().signal,
    began: clock.now(),
    windowMs: WINDOW_MS,
    reportMs: 5000,
    stillStarting: async () => Promise.resolve(),
  });
  let settled: ContainerState | Error | null = null;
  waiting.then(
    (state) => {
      settled = state;
    },
    (error: unknown) => {
      settled = error as Error;
    },
  );
  for (let tick = 0; tick < 1000 && settled === null; tick += 1) {
    await Bun.sleep(0);
    clock.advance(POLL_MS);
  }
  if (settled === null) throw new Error('waitHealthy did not settle');
  return { result: settled, inspects, waitedMs: clock.now() };
};

describe('waitHealthy', () => {
  // High tier (the start's health wait). Bug caught: a start that is healthy at once gaining a wait
  // (the first check must answer, as before).
  test('a container healthy at the first check returns after one inspect, no wait', async () => {
    const { result, inspects, waitedMs } = await waitOn([{ health: 'healthy' }]);
    expect([(result as ContainerState).health, inspects, waitedMs <= POLL_MS]).toEqual([
      'healthy',
      1,
      true,
    ]);
  });

  // High tier. Bug caught: a running container the daemon reports with no health state yet, though
  // its check was made, failing the start at the 60 s window as "not healthy" when the check
  // turns healthy a little later.
  test('no health state yet on a container made with a check is waited for past the window', async () => {
    const script = [
      ...Array.from({ length: 70 }, () => ({ health: 'none' as const })),
      { health: 'healthy' as const },
    ];
    const { result, waitedMs } = await waitOn(script);
    expect([(result as ContainerState).health, waitedMs > WINDOW_MS]).toEqual(['healthy', true]);
  });

  // High tier. Bug caught: a failure that names no state, so the next reader cannot tell a service
  // that never started its check from one that was still starting.
  test('a container with no health check at all fails at the window, naming its status and health', async () => {
    const { result, waitedMs } = await waitOn([{ health: 'none', healthStartPeriodMs: null }]);
    expect([(result as Error).message, waitedMs >= WINDOW_MS]).toEqual([
      'It was not healthy after 60 s (its container is running, health none)',
      true,
    ]);
  });
});

describe('health check credentials', () => {
  test('High: no health check holds the admin password, so a changed one cannot fail it', () => {
    for (const definition of registry.list()) {
      expect(definition.healthcheck.test.join(' ')).not.toContain(definition.adminPasswordEnv);
    }
  });

  test('High: a stopped container made with the old password-bearing check is made again', () => {
    const dragonfly = registry.get('dragonfly');
    const stopped = container({
      status: 'exited',
      healthTest: ['CMD-SHELL', 'redis-cli -a "$DFLY_requirepass" --no-auth-warning ping'],
      env: { [dragonfly.adminPasswordEnv]: 'secret' },
    });
    expect(hasStaleHealthCheck(stopped, dragonfly)).toBe(true);
    expect(
      hasStaleHealthCheck({ ...stopped, healthTest: dragonfly.healthcheck.test }, dragonfly),
    ).toBe(false);
    expect(hasStaleHealthCheck({ ...stopped, status: 'running' }, dragonfly)).toBe(false);
  });
});
