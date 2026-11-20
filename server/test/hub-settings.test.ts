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
});

afterAll(async () => {
  await h.stop();
});

afterEach(() => {
  delete Bun.env['HUB_TASK_DEPENDENCY_GATE'];
  delete Bun.env['HUB_STALL_SECONDS'];
  delete Bun.env['HUB_RUN_NUDGE_SECONDS'];
  delete Bun.env['HUB_CACHE_MISS_TOKENS'];
  delete Bun.env['HUB_MAX_TURNS'];
  delete Bun.env['HUB_REFUSE_WORKERS_PAST_CONTEXT'];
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
    ['maxTurns', 1, true],
    ['maxTurns', 0, false],
    ['maxTurns', 200, true],
    ['maxTurns', 201, false],
    ['maxTurns', 50.5, false],
    ['maxTurns', null, true],
    ['refuseContextLimitWorkers', true, true],
    ['refuseContextLimitWorkers', false, true],
    ['refuseContextLimitWorkers', null, true],
    ['refuseContextLimitWorkers', 'on', false],
    ['refuseContextLimitWorkers', 1, false],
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

  // Medium tier. Bug caught: Max turns defaulting to anything but 50, the toggle defaulting to on,
  // a toggle environment value of any other text counting as a value, the stored value not
  // winning, or null not clearing the stored value.
  test('Max turns defaults to 50 and the refusal toggle to off; each follows the same order', async () => {
    const user = await h.newUser();
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const fresh = (await h.api(user, 'GET', '/api/v1/settings')).json;
      expect(fresh.maxTurns).toEqual({ value: 50, source: 'default', stored: null, fallback: 50 });
      expect(fresh.refuseContextLimitWorkers).toEqual({
        value: false,
        source: 'default',
        stored: null,
        fallback: false,
      });

      Bun.env['HUB_MAX_TURNS'] = '80';
      Bun.env['HUB_REFUSE_WORKERS_PAST_CONTEXT'] = 'TRUE';
      const fromEnv = (await h.api(user, 'GET', '/api/v1/settings')).json;
      expect(fromEnv.maxTurns).toEqual({
        value: 80,
        source: 'environment',
        stored: null,
        fallback: 80,
      });
      expect(fromEnv.refuseContextLimitWorkers.value).toBe(true);
      expect(fromEnv.refuseContextLimitWorkers.source).toBe('environment');

      // out of bounds, and not true or false: both ignored with a warning
      Bun.env['HUB_MAX_TURNS'] = '0';
      Bun.env['HUB_REFUSE_WORKERS_PAST_CONTEXT'] = 'yes';
      const ignored = (await h.api(user, 'GET', '/api/v1/settings')).json;
      expect(ignored.maxTurns.source).toBe('default');
      expect(ignored.refuseContextLimitWorkers.source).toBe('default');
      delete Bun.env['HUB_MAX_TURNS'];
      delete Bun.env['HUB_REFUSE_WORKERS_PAST_CONTEXT'];

      const patched = await h.api(user, 'PATCH', '/api/v1/settings', {
        maxTurns: 120,
        refuseContextLimitWorkers: true,
      });
      expect(patched.json.maxTurns).toEqual({
        value: 120,
        source: 'stored',
        stored: 120,
        fallback: 50,
      });
      expect(patched.json.refuseContextLimitWorkers).toEqual({
        value: true,
        source: 'stored',
        stored: true,
        fallback: false,
      });
      expect((await h.api(user, 'PATCH', '/api/v1/settings', { maxTurns: 0 })).status).toBe(400);
      expect((await h.api(user, 'GET', '/api/v1/settings')).json.maxTurns.value).toBe(120);

      // a stored false is a value, not "not set"
      const off = await h.api(user, 'PATCH', '/api/v1/settings', {
        refuseContextLimitWorkers: false,
      });
      expect(off.json.refuseContextLimitWorkers).toMatchObject({ value: false, stored: false });

      const cleared = await h.api(user, 'PATCH', '/api/v1/settings', {
        maxTurns: null,
        refuseContextLimitWorkers: null,
      });
      expect(cleared.json.maxTurns).toEqual({
        value: 50,
        source: 'default',
        stored: null,
        fallback: 50,
      });
      expect(cleared.json.refuseContextLimitWorkers.source).toBe('default');
    } finally {
      warn.mockRestore();
    }
  });
});
