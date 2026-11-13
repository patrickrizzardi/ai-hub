import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { chmod } from 'node:fs/promises';
import {
  HOST_ADMIN_RUN,
  HOST_OBSERVE,
  HOST_TOOLS,
  secondsFromNow,
  startHostWorld,
  VALID_HOST_INPUT,
  WRONG_HOST_KEY,
} from './hostAccessWorld';
import type { HostWorld } from './hostAccessWorld';
import type { Harness } from './harness';

/*
 * R11, from the transport seam contract (card #335) and the audit contract (card #337): a transport
 * that is refused or unreachable gives the agent a refusal that names it, and the audit row, written
 * before the command ran, ends `failed`. Errors are values: the tool answers, it does not throw.
 *
 * High tier (the transport is the one door to the host, and the audit row is the owner's record of
 * what was tried). `unreachable` is a closed port (the world's default). `refused` is the compose
 * sshd with a pinned host key that is not its key; it needs that sshd in the environment the suite
 * started in. `notConfigured` (a gap in the config, per the seam contract's addition) is its own
 * refusal and not a failed command, so it is read on the answer alone.
 */

let world: HostWorld;
let hub: Harness;

beforeAll(async () => {
  world = await startHostWorld();
  hub = world.hub;
});

afterAll(async () => {
  await world.stop();
});

beforeEach(async () => {
  world.resetHostEnv();
  await world.clearHostRows();
});

describe('R11: a transport refused or unreachable', () => {
  // High tier. Bug caught: an unreachable host thrown past the tool (the run sees a crash, not a
  // refusal), reported as success or as a different kind; the audit row missing (written only on
  // success) or left `running` forever; the admin level's row not tied to its session.
  test('unreachable: both levels answer with a refusal naming unreachable, the audit row is failed', async () => {
    const owner = await world.newOwner(true);
    const agentId = await world.newHostAgent(owner, 'Operator', ['Read', ...HOST_TOOLS]);
    const run = await world.startSession(owner, agentId);
    const openId = await world.seedAdminSession({
      userId: owner.user,
      sessionId: run.sessionId,
      status: 'open',
      expiresAt: secondsFromNow(1800),
    });

    const observed = await world.call(run, HOST_OBSERVE, VALID_HOST_INPUT[HOST_OBSERVE] ?? {});
    const administered = await world.call(
      run,
      HOST_ADMIN_RUN,
      VALID_HOST_INPUT[HOST_ADMIN_RUN] ?? {},
    );

    expect([observed.refused, administered.refused]).toEqual([true, true]);
    expect(observed.text).toContain('unreachable');
    expect(administered.text).toContain('unreachable');
    const rows = await world.commands(owner.user);
    expect(rows.map((row) => [row.level, row.status, row.adminSessionId])).toEqual([
      ['observe', 'failed', null],
      ['admin', 'failed', openId],
    ]);
    expect(rows.every((row) => row.finishedAt !== null)).toBe(true);
    // and the hub admin's audit list shows them as failed
    const listed = await hub.api(owner.user, 'GET', '/api/v1/host/commands');
    expect(listed.status).toBe(200);
    expect(listed.text).toContain('failed');
  });

  // High tier. Bug caught: a host whose key does not match the pinned key (the transport reached
  // the server and was refused) reported as unreachable, or connected anyway; the audit row not
  // failed.
  test('refused: the answer names refused and not unreachable, the audit row is failed', async () => {
    const owner = await world.newOwner(true);
    const agentId = await world.newHostAgent(owner, 'Observer', ['Read', HOST_OBSERVE]);
    const run = await world.startSession(owner, agentId);
    world.useComposeSshd();
    expect(
      Bun.env['HOST_SSH_HOST'],
      'the compose sshd is not in the test environment',
    ).toBeDefined();
    expect(Bun.env['HOST_SSH_HOST_KEY']).not.toBe(WRONG_HOST_KEY);
    world.setEnv('HOST_SSH_HOST_KEY', WRONG_HOST_KEY);

    const outcome = await world.call(run, HOST_OBSERVE, VALID_HOST_INPUT[HOST_OBSERVE] ?? {});

    expect(outcome.refused).toBe(true);
    expect(outcome.text).toContain('refused');
    expect(outcome.text).not.toContain('unreachable');
    const rows = await world.commands(owner.user);
    expect(rows.map((row) => [row.level, row.status])).toEqual([['observe', 'failed']]);
  });

  // High tier. Bug caught, one row per gap: an unset transport, a missing variable or a key file
  // that is missing or readable by others falling through to a default (an ssh with the wrong
  // identity) or answered as unreachable, which sends the owner looking at the network; a
  // refusal that does not name what is missing. Whether this refusal also writes a failed row is
  // not fixed by the contract, so the rows are not read.
  test.each([
    ['HOST_TRANSPORT is unset', 'HOST_TRANSPORT'],
    ['HOST_SSH_HOST is unset', 'HOST_SSH_HOST'],
    ['the observe key file is missing', 'HOST_SSH_OBSERVE_KEY_FILE'],
    ['the observe key file is readable by others', 'HOST_SSH_OBSERVE_KEY_FILE'],
  ])('notConfigured: %s, the refusal names %s', async (gap, name) => {
    const owner = await world.newOwner(true);
    const agentId = await world.newHostAgent(owner, 'Observer', ['Read', HOST_OBSERVE]);
    const run = await world.startSession(owner, agentId);
    if (gap === 'HOST_TRANSPORT is unset') world.setEnv('HOST_TRANSPORT', undefined);
    if (gap === 'HOST_SSH_HOST is unset') world.setEnv('HOST_SSH_HOST', undefined);
    if (gap === 'the observe key file is missing') {
      world.setEnv('HOST_SSH_OBSERVE_KEY_FILE', `${world.keyFile}.missing`);
    }
    if (gap === 'the observe key file is readable by others') await chmod(world.keyFile, 0o644);

    try {
      const outcome = await world.call(run, HOST_OBSERVE, VALID_HOST_INPUT[HOST_OBSERVE] ?? {});
      expect(outcome.refused).toBe(true);
      expect(outcome.text).toContain(name);
      expect(outcome.text).not.toContain('unreachable');
    } finally {
      await chmod(world.keyFile, 0o600);
    }
  });
});
