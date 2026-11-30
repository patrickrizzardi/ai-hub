import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import ProjectToolchain from '../database/models/ProjectToolchain';
import ToolchainVersion from '../database/models/ToolchainVersion';
import { repoPath } from '../modules/worktrees/paths';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * GET /projects/:id/toolchains/missing (transport/http/toolchains.ts, modules/toolchains/
 * repoNeedsRead.ts) through the real HTTP layer, a real database and a real hub repository. Medium
 * tier: one flow per promise the project page's warning depends on.
 */

let h: Harness;
let owner: number;
let other: number;

beforeAll(async () => {
  h = await startHarness();
  owner = await h.newUser();
  other = await h.newUser();
});

afterAll(async () => {
  await h.stop();
});

const missingOf = async (project: number, user = owner): Promise<Array<string>> => {
  const answer = await h.api(user, 'GET', `/api/v1/projects/${project}/toolchains/missing`);
  expect(answer.status).toBe(200);
  return (answer.json.missing as Array<{ toolchain: string }>).map(({ toolchain }) => toolchain);
};

describe('the toolchains a project needs and lacks', () => {
  // Bug caught: a root file read as the wrong toolchain, a picked toolchain still warned about, or a
  // file below the root counted.
  test('root files name the toolchains, picks clear them, and only the root counts', async () => {
    const { id: project } = await h.newHubProject(owner, 'polyglot');
    await commitToBranch(repoPath(project), 'main', {
      'Cargo.toml': '[package]\n',
      'pyproject.toml': '[project]\n',
      'sub/go.mod': 'module x\n',
    });
    const first = await h.api(owner, 'GET', `/api/v1/projects/${project}/toolchains/missing`);
    expect(first.json).toEqual({
      projectId: project,
      commit: expect.stringMatching(/^[0-9a-f]{40}$/u),
      missing: [
        { toolchain: 'rust', label: 'Rust', file: 'Cargo.toml' },
        { toolchain: 'python', label: 'Python', file: 'pyproject.toml' },
      ],
    });
    await ToolchainVersion.create({ toolchain: 'rust', version: '1.98.1', verified: true });
    await ProjectToolchain.create({
      projectId: project,
      toolchain: 'rust',
      version: '1.98.1',
    });
    expect(await missingOf(project)).toEqual(['python']);
  });

  // Bug caught: a Bun-only repo warned about node, or a repo that says it needs Node did not.
  test('a package.json asks for node unless the repo is Bun-only', async () => {
    const { id: bunOnly } = await h.newHubProject(owner, 'bun-only');
    await commitToBranch(repoPath(bunOnly), 'main', {
      'package.json': '{"name":"x"}',
      'bun.lock': '',
    });
    expect(await missingOf(bunOnly)).toEqual([]);
    const { id: npm } = await h.newHubProject(owner, 'npm-no-engines');
    await commitToBranch(repoPath(npm), 'main', {
      'package.json': '{"name":"x"}',
      'package-lock.json': '{}',
    });
    expect(await missingOf(npm)).toEqual(['node']);
    const { id: bunEngines } = await h.newHubProject(owner, 'bun-with-engines');
    await commitToBranch(repoPath(bunEngines), 'main', {
      'package.json': '{"engines":{"node":">=22"}}',
      'bun.lock': '',
    });
    expect(await missingOf(bunEngines)).toEqual(['node']);
    const { id: nvmrc } = await h.newHubProject(owner, 'node-nvmrc');
    await commitToBranch(repoPath(nvmrc), 'main', { 'package.json': '{}', '.nvmrc': '22\n' });
    expect(await missingOf(nvmrc)).toEqual(['node']);
  });

  // Bug caught: an empty list standing in for a repo the hub could not read, which would hide the
  // warning, or another user's project being readable.
  test('an unreadable repo is refused by name; another user never sees the project', async () => {
    const folderOnly = await h.newProject(owner, 'folder-only');
    const refused = await h.api(owner, 'GET', `/api/v1/projects/${folderOnly}/toolchains/missing`);
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe('repoUnreadable');
    expect(refused.json.error).toContain("its folder is not the hub's checkout");
    const { id: project } = await h.newHubProject(owner, 'mine');
    const foreign = await h.api(other, 'GET', `/api/v1/projects/${project}/toolchains/missing`);
    expect(foreign.status).toBe(404);
    expect(foreign.json.code).toBe('projectNotFound');
  });

  test('a repo that needs nothing answers an empty list', async () => {
    const { id: project } = await h.newHubProject(owner, 'plain');
    expect(await missingOf(project)).toEqual([]);
  });
});
