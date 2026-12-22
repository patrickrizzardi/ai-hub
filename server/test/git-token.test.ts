import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

describe("reading the owner's GitHub token", () => {
  // Bug caught: a secrets store that failed to open the token (a decryption failure) was read as
  // "the owner has no token", so a project refresh quietly stopped and nothing said why.
  test('High: no stored token is null, a token that cannot be opened is thrown', async () => {
    const { gitTokenOrNull } = await import('../modules/worktrees/project');
    const { default: Secret } = await import('../database/models/Secret');
    const userWithout = await h.newUser();
    expect(await gitTokenOrNull(userWithout)).toBeNull();

    const user = await h.newUser();
    await h.newGitToken(user);
    expect(typeof (await gitTokenOrNull(user))).toBe('string');
    await Secret.update({ ciphertext: Buffer.alloc(32) }, { where: { userId: user, kind: 'git' } });
    await expect(gitTokenOrNull(user)).rejects.toThrow();
  });

  // Bug caught: the conversion's refresh of an already converted GitHub project took the same
  // failure for "no token", reported "refreshed", and fetched nothing.
  test('High: a refresh of a converted project says failed when the token cannot be opened', async () => {
    const { default: Project } = await import('../database/models/Project');
    const { default: Secret } = await import('../database/models/Secret');
    const { newWorkspacePath } = await import('../modules/projects/workspace');
    const { convertProject } = await import('../modules/projects/convert');
    const user = await h.newUser();
    await h.newGitToken(user);
    const name = `token${crypto.randomUUID().slice(0, 8)}`;
    await h.fixtureRepo('acme', name);
    const project = await Project.create({
      userId: user,
      name,
      githubUrl: `https://github.com/acme/${name}`,
      workspacePath: newWorkspacePath(),
      hubCheckout: true,
    });
    await Secret.update({ ciphertext: Buffer.alloc(32) }, { where: { userId: user, kind: 'git' } });
    const report = await convertProject(project, { dryRun: false });
    expect(report.outcome).toBe('failed');
  });
});
