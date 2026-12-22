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
    ['contextNudgeEveryTokens', 0, true],
    ['contextNudgeEveryTokens', 9999, false],
    ['contextNudgeEveryTokens', 10_000, true],
    ['contextNudgeEveryTokens', 1_000_000, true],
    ['contextNudgeEveryTokens', 1_000_001, false],
    ['contextNudgeEveryTokens', -10_000, false],
    ['contextNudgeLevels', [], true],
    ['contextNudgeLevels', [300_000, 500_000], true],
    ['contextNudgeLevels', [500_000, 300_000], true],
    ['contextNudgeLevels', [1000, 1_000_000], true],
    ['contextNudgeLevels', [999], false],
    ['contextNudgeLevels', [1_000_001], false],
    ['contextNudgeLevels', [0], false],
    ['contextNudgeLevels', [-300_000], false],
    ['contextNudgeLevels', [1.5 * 1000], true],
    ['contextNudgeLevels', [300_000.5], false],
    ['contextNudgeLevels', [300_000, 300_000], false],
    ['contextNudgeLevels', Array.from({ length: 20 }, (_, i) => 1000 + i), true],
    ['contextNudgeLevels', Array.from({ length: 21 }, (_, i) => 1000 + i), false],
    ['contextNudgeLevels', '300000', false],
    ['contextNudgeLevels', null, true],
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
  // Medium tier (the settings endpoints). Bug caught: a setting still read from an environment
  // variable, the stored value not winning over the default, null not clearing an override, a
  // PATCH answering with less than the full settings or with values a GET would not show, or an
  // invalid PATCH writing part of itself.
  test('a stored value wins, then the default; the environment is not read; null clears', async () => {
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
      expect(fresh.json.contextNudgeLevels).toEqual({
        value: [300_000, 500_000],
        source: 'default',
        stored: null,
        fallback: [300_000, 500_000],
      });
      expect(fresh.json.contextNudgeEveryTokens.value).toBe(100_000);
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

      // the former environment variables of the settings are not read: still the defaults
      Bun.env['HUB_TASK_DEPENDENCY_GATE'] = 'inReview';
      Bun.env['HUB_STALL_SECONDS'] = '120';
      Bun.env['HUB_CACHE_MISS_TOKENS'] = '0';
      Bun.env['HUB_MAX_TURNS'] = '80';
      Bun.env['HUB_REFUSE_WORKERS_PAST_CONTEXT'] = 'true';
      const ignoredEnv = (await h.api(user, 'GET', '/api/v1/settings')).json;
      expect(ignoredEnv.stallSeconds).toEqual(fresh.json.stallSeconds);
      expect(ignoredEnv.cacheMissTokens).toEqual(fresh.json.cacheMissTokens);
      expect(ignoredEnv.taskDependencyGate).toEqual(fresh.json.taskDependencyGate);
      expect(ignoredEnv.maxTurns).toEqual(fresh.json.maxTurns);
      expect(ignoredEnv.refuseContextLimitWorkers).toEqual(fresh.json.refuseContextLimitWorkers);

      const patched = await h.api(user, 'PATCH', '/api/v1/settings', {
        stallSeconds: 0,
        contextNudgeLevels: [400_000, 50_000],
        cacheMissTokens: 512,
        taskDependencyGate: 'needsReview',
      });
      expect(patched.status).toBe(200);
      expect(patched.json.taskDependencyGate).toEqual({
        value: 'needsReview',
        source: 'stored',
        stored: 'needsReview',
        fallback: 'done',
      });
      expect(patched.json.stallSeconds).toEqual({
        value: 0,
        source: 'stored',
        stored: 0,
        fallback: 600,
      });
      expect(patched.json.contextNudgeLevels).toEqual({
        value: [50_000, 400_000],
        source: 'stored',
        stored: [50_000, 400_000],
        fallback: [300_000, 500_000],
      });
      expect(patched.json.cacheMissTokens).toEqual({
        value: 512,
        source: 'stored',
        stored: 512,
        fallback: 128,
      });
      expect(patched.json.maxRunningSessions.value).toBe(8);
      expect(await h.api(user, 'GET', '/api/v1/settings')).toMatchObject({ json: patched.json });

      const refused = await h.api(user, 'PATCH', '/api/v1/settings', {
        contextNudgeLevels: [60_000],
        stallSeconds: 1,
      });
      expect(refused.status).toBe(400);
      expect(refused.json.issues[0].path).toBe('stallSeconds');
      expect((await h.api(user, 'GET', '/api/v1/settings')).json.contextNudgeLevels.value).toEqual([
        50_000, 400_000,
      ]);

      const cleared = await h.api(user, 'PATCH', '/api/v1/settings', { stallSeconds: null });
      expect(cleared.json.stallSeconds).toEqual({
        value: 600,
        source: 'default',
        stored: null,
        fallback: 600,
      });
      expect(cleared.json.contextNudgeLevels.value).toEqual([50_000, 400_000]);
      expect((await h.api(user, 'GET', '/api/v1/settings')).json.stallSeconds.value).toBe(600);
    } finally {
      warn.mockRestore();
    }
  });

  test('the sizes list is sorted when stored, an empty list is a stored value, and a refusal names the size', async () => {
    const user = await h.newUser();
    const sorted = await h.api(user, 'PATCH', '/api/v1/settings', {
      contextNudgeLevels: [700_000, 200_000, 450_000],
    });
    expect(sorted.json.contextNudgeLevels.value).toEqual([200_000, 450_000, 700_000]);
    const off = await h.api(user, 'PATCH', '/api/v1/settings', { contextNudgeLevels: [] });
    expect(off.json.contextNudgeLevels).toEqual({
      value: [],
      source: 'stored',
      stored: [],
      fallback: [300_000, 500_000],
    });
    const { hubSettings } = await import('../modules/settings/hubSettings');
    expect((await hubSettings()).contextNudgeLevels).toEqual([]);
    const twice = await h.api(user, 'PATCH', '/api/v1/settings', {
      contextNudgeLevels: [300_000, 300_000],
    });
    expect(twice.status).toBe(400);
    expect(twice.json.issues[0].message).toBe('300,000 is listed twice');
    for (const refused of [
      [-1],
      [999],
      [1_000_001],
      [1.5],
      Array.from({ length: 21 }, (_, position) => (position + 1) * 10_000),
    ]) {
      const response = await h.api(user, 'PATCH', '/api/v1/settings', {
        contextNudgeLevels: refused,
      });
      expect([refused, response.status]).toEqual([refused, 400]);
    }
    const small = await h.api(user, 'PATCH', '/api/v1/settings', { contextNudgeEveryTokens: 9999 });
    expect(small.status).toBe(400);
    expect(small.json.issues[0].message).toContain('10000');
    const back = await h.api(user, 'PATCH', '/api/v1/settings', { contextNudgeLevels: null });
    expect(back.json.contextNudgeLevels.source).toBe('default');
    expect((await h.api(user, 'GET', '/api/v1/settings')).json.contextNudgeLevels.value).toEqual([
      300_000, 500_000,
    ]);
  });

  // Medium tier. Bug caught: Max turns defaulting to anything but 50, the toggle defaulting to on,
  // the stored value not winning, or null not clearing the stored value.
  test('Max turns defaults to 50 and the refusal toggle to off; a stored value wins', async () => {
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
