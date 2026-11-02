import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as v from 'valibot';
import { HubSettingsPatchSchema } from '../../shared/validation/HubSettings';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The hub's settings (modules/settings/hubSettings.ts) through the real HTTP layer and a real
 * database. The bounds are a validator, High tier, so they get a table of their edges; how a value
 * is chosen and changed is one Medium-tier flow. Run with the compose stack up: see harness.ts.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
}, 120_000);

afterAll(async () => {
  await h.stop();
}, 60_000);

afterEach(() => {
  delete Bun.env['HUB_TASK_DEPENDENCY_GATE'];
  delete Bun.env['HUB_STALL_SECONDS'];
  delete Bun.env['HUB_RUN_NUDGE_SECONDS'];
  delete Bun.env['HUB_CACHE_MISS_TOKENS'];
});

describe('the bounds of each setting', () => {
  // High tier (a validator). Bug caught: an edge let through or refused (0 where it means "off",
  // 0 where it would make every limit or timeout zero, one under or over a bound, a fraction, a
  // string), or null not accepted as "clear".
  test.each([
    ['maxRunningSessions', 1, true],
    ['maxRunningSessions', 0, false],
    ['maxRunningSessions', 100, true],
    ['maxRunningSessions', 101, false],
    ['waitTimeoutSeconds', 5, true],
    ['waitTimeoutSeconds', 4, false],
    ['waitTimeoutSeconds', 0, false],
    ['waitTimeoutSeconds', 86_400, true],
    ['waitTimeoutSeconds', 86_401, false],
    ['runNudgeSeconds', 0, true],
    ['runNudgeSeconds', 4, false],
    ['runNudgeSeconds', 5, true],
    ['stallSeconds', 0, true],
    ['stallSeconds', 4, false],
    ['stallSeconds', 86_401, false],
    ['contextNudgeTokens', 0, true],
    ['contextNudgeTokens', 999, false],
    ['contextNudgeTokens', 1000, true],
    ['contextNudgeTokens', 1_000_000, true],
    ['contextNudgeTokens', 1_000_001, false],
    ['cacheMissTokens', 0, true],
    ['cacheMissTokens', 1, true],
    ['cacheMissTokens', -1, false],
    ['cacheMissTokens', 1_000_000, true],
    ['cacheMissTokens', 1_000_001, false],
    ['taskDependencyGate', 'needsReview', true],
    ['taskDependencyGate', 'inReview', true],
    ['taskDependencyGate', 'done', true],
    ['taskDependencyGate', 'queued', false],
    ['taskDependencyGate', 3, false],
    ['taskDependencyGate', null, true],
    ['stallSeconds', 5.5, false],
    ['stallSeconds', '600', false],
    ['stallSeconds', null, true],
    ['nonsense', 5, false],
  ])('%s = %p is allowed: %p', (name, value, allowed) => {
    expect(v.safeParse(HubSettingsPatchSchema, { [name]: value }).success).toBe(allowed);
  });
});

describe('reading and changing the settings', () => {
  // Medium tier (the settings endpoints). Bug caught: the stored value not winning over the
  // environment, the environment not winning over the default, null not clearing an override, a
  // PATCH answering with less than the full settings or with values a GET would not show, or an
  // invalid PATCH writing part of itself.
  test('a stored value wins, then the environment, then the default; null clears', async () => {
    const user = await h.newUser();
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const fresh = await h.api(user, 'GET', '/api/v1/settings');
      expect(fresh.status).toBe(200);
      expect(fresh.json.stallSeconds).toEqual({
        value: 600,
        source: 'default',
        stored: null,
        fallback: 600,
      });
      expect(fresh.json.maxRunningSessions.value).toBe(8);
      expect(fresh.json.waitTimeoutSeconds.value).toBe(1800);
      expect(fresh.json.runNudgeSeconds.value).toBe(1800);
      expect(fresh.json.contextNudgeTokens.value).toBe(300_000);
      expect(fresh.json.cacheMissTokens).toEqual({
        value: 128,
        source: 'default',
        stored: null,
        fallback: 128,
      });

      expect(fresh.json.taskDependencyGate).toEqual({
        value: 'done',
        source: 'default',
        stored: null,
        fallback: 'done',
      });

      Bun.env['HUB_TASK_DEPENDENCY_GATE'] = 'inReview';
      Bun.env['HUB_STALL_SECONDS'] = '120';
      // out of bounds, so ignored with a warning
      Bun.env['HUB_RUN_NUDGE_SECONDS'] = '3';
      Bun.env['HUB_CACHE_MISS_TOKENS'] = '0';
      const fromEnv = (await h.api(user, 'GET', '/api/v1/settings')).json;
      expect(fromEnv.cacheMissTokens.source).toBe('environment');
      expect(fromEnv.cacheMissTokens.value).toBe(0);
      expect(fromEnv.stallSeconds).toEqual({
        value: 120,
        source: 'environment',
        stored: null,
        fallback: 120,
      });
      expect(fromEnv.runNudgeSeconds.source).toBe('default');
      expect(fromEnv.taskDependencyGate.source).toBe('environment');
      expect(fromEnv.taskDependencyGate.value).toBe('inReview');

      const patched = await h.api(user, 'PATCH', '/api/v1/settings', {
        stallSeconds: 0,
        contextNudgeTokens: 50_000,
        cacheMissTokens: 512,
        taskDependencyGate: 'needsReview',
      });
      expect(patched.status).toBe(200);
      expect(patched.json.taskDependencyGate).toEqual({
        value: 'needsReview',
        source: 'stored',
        stored: 'needsReview',
        fallback: 'inReview',
      });
      expect(patched.json.stallSeconds).toEqual({
        value: 0,
        source: 'stored',
        stored: 0,
        fallback: 120,
      });
      expect(patched.json.contextNudgeTokens.value).toBe(50_000);
      expect(patched.json.cacheMissTokens).toEqual({
        value: 512,
        source: 'stored',
        stored: 512,
        fallback: 0,
      });
      expect(patched.json.maxRunningSessions.value).toBe(8);
      expect(await h.api(user, 'GET', '/api/v1/settings')).toMatchObject({ json: patched.json });

      const refused = await h.api(user, 'PATCH', '/api/v1/settings', {
        contextNudgeTokens: 60_000,
        stallSeconds: 1,
      });
      expect(refused.status).toBe(400);
      expect(refused.json.issues[0].path).toBe('stallSeconds');
      expect((await h.api(user, 'GET', '/api/v1/settings')).json.contextNudgeTokens.value).toBe(
        50_000,
      );

      const cleared = await h.api(user, 'PATCH', '/api/v1/settings', { stallSeconds: null });
      expect(cleared.json.stallSeconds).toEqual({
        value: 120,
        source: 'environment',
        stored: null,
        fallback: 120,
      });
      expect(cleared.json.contextNudgeTokens.value).toBe(50_000);
      expect((await h.api(user, 'GET', '/api/v1/settings')).json.stallSeconds.value).toBe(120);
    } finally {
      warn.mockRestore();
    }
  });
});
