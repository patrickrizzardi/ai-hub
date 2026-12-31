import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sequelize } from '../database/models';
import Project from '../database/models/Project';
import { findOwned } from '../modules/findOwned';
import { startHarness } from './harness';
import type { Harness } from './harness';

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness();
});

afterAll(async () => {
  await harness.stop();
});

class NotYours extends Error {}

describe('findOwned', () => {
  test('High: another user reads a row by its id', async () => {
    const owner = await harness.newUser();
    const stranger = await harness.newUser();
    const projectId = await harness.newProject(owner, 'owned-project');

    const found = await findOwned(Project, { id: projectId, userId: owner }, () => new NotYours());
    expect(found.id).toBe(projectId);

    const strangerLookup = findOwned(
      Project,
      { id: projectId, userId: stranger },
      () => new NotYours(),
    );
    await expect(strangerLookup).rejects.toBeInstanceOf(NotYours);
  });

  test('High: a lookup inside a transaction skips another user row too', async () => {
    const owner = await harness.newUser();
    const stranger = await harness.newUser();
    const projectId = await harness.newProject(owner, 'owned-in-transaction');

    const outcome = await sequelize.transaction(async (transaction) => ({
      found: await findOwned(
        Project,
        { id: projectId, userId: owner, transaction },
        () => new NotYours(),
      ),
      stranger: await findOwned(
        Project,
        { id: projectId, userId: stranger, transaction },
        () => new NotYours(),
      ).catch((error: unknown) => error),
    }));
    expect(outcome.found.id).toBe(projectId);
    expect(outcome.stranger).toBeInstanceOf(NotYours);
  });
});
