import { afterAll, beforeAll, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { until } from './polling';

/*
 * The count worker (modules/library/countWorker.ts) against a real database and the harness's token
 * seam: it measures a row on the write that saved it.
 */

let h: Harness;
let stopWorker: () => void = () => undefined;

beforeAll(async () => {
  h = await startHarness();
  const { startCountWorker } = await import('../modules/library/countWorker');
  stopWorker = startCountWorker();
});

afterAll(async () => {
  stopWorker();
  await h.stop();
});

test("Medium: a saved rule is measured by the worker on the write, with no poll tick (bug: a saved rule's token counts waiting for a poll tick (2 s, then up to 60 s after a failure) when the write that saved it is the event. The wait here has no clock but the suite's liveness limit, so a worker that needs a tick to notice a write fails it)", async () => {
  const { default: Rule } = await import('../database/models/Rules');
  const user = await h.newUser();
  await h.newAccount(user);
  const saved = await h.api(user, 'POST', '/api/v1/rules', {
    name: `measured-on-write-${crypto.randomUUID().slice(0, 8)}`,
    description: 'Read when measuring',
    content: 'Count these characters.',
    trigger: { by: 'ALWAYS' },
    roleIds: [],
  });
  expect(saved.status).toBe(201);
  await until(
    async () => {
      const row = await Rule.findByPk(saved.json.id);
      return row?.headerTokens !== null && row?.contentTokens !== null;
    },
    { unlimited: true, intervalMs: 5 },
  );
});
