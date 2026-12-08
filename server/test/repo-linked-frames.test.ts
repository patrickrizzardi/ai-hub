import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HubToolName } from '../../shared/validation/Claude';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { commitToBranch, runGit, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Repo-linked artifact frames (migration 154, modules/artifacts/repoFrames.ts): a frame that shows
 * a file of a project's hub repository at the commit its ref resolves to when the frame is read.
 * Medium tier: the agent tools create and repoint the frame, the owner's GET shows it; real
 * database and a real git repository, nothing mocked. The refusals are untrusted input (path, ref,
 * another user's project), so they are the High part.
 */

const LIMITS: HubToolLimits = { toolTimeoutMs: 10_000, waitMs: 7_000 };
const MIB = 1024 * 1024;
const api = '/api/v1';
const TOOLS = [
  'mcp__hub__artifact_create',
  'mcp__hub__artifact_update',
  'mcp__hub__artifact_read',
] as const satisfies ReadonlyArray<HubToolName>;

let h: Harness;
const world = { user: 0, agent: 0, account: 0, project: 0, repo: '' };
let made = 0;

beforeAll(async () => {
  h = await startHarness();
  world.user = await h.newUser();
  world.account = await h.newAccount(world.user);
  world.agent = await h.newAgent(world.user, { name: 'Mapper', tools: [...TOOLS] });
});

afterAll(async () => {
  await h.stop();
});

const freshProject = async (): Promise<void> => {
  made += 1;
  const project = await h.newHubProject(world.user, `Mapped ${made}`);
  world.project = project.id;
  const { repoPath } = await import('../modules/worktrees/paths');
  world.repo = repoPath(project.id);
  await commitToBranch(world.repo, 'main', { 'docs/map.html': '<h1>map one</h1>' });
};

const tipOfMain = async (): Promise<string> => {
  const { repoGit } = await import('../modules/git/repoGit');
  return (await repoGit.tipOf(world.repo, 'HEAD')) ?? '';
};

const removeOnMain = async (path: string): Promise<void> => {
  const work = await mkdtemp(join(tmpdir(), 'remove-'));
  await rm(work, { recursive: true });
  await runGit(world.repo, ['worktree', 'add', '--quiet', work, 'main']);
  try {
    await runGit(work, ['rm', '--quiet', path]);
    await runGit(work, ['commit', '--quiet', '-m', 'remove']);
  } finally {
    await runGit(world.repo, ['worktree', 'remove', '--force', work]);
  }
};

const agent = async () => {
  const { default: Session } = await import('../database/models/Session');
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const sessionId = crypto.randomUUID();
  const { user, account, agent: agentId } = world;
  await Session.create({
    id: sessionId,
    accountId: account,
    userId: user,
    agentId,
    projectId: null,
    noProject: true,
  });
  const ops = opsMadeElsewhere(
    { userId: user, sessionId, agentId },
    LIMITS,
    () => undefined,
    () => undefined,
  );
  const set = hubToolsFor([...TOOLS], ops as unknown as HubOps, LIMITS);
  return async (
    tool: 'artifact_create' | 'artifact_update' | 'artifact_read',
    input: Record<string, unknown>,
  ) => {
    const definition = set.tools[set.names.indexOf(`mcp__hub__${tool}`)];
    if (definition === undefined) throw new Error(`no ${tool}`);
    const result = (await definition.handler(input, {})) as ToolText;
    return {
      text: result.content.map(({ text }) => text).join('\n'),
      error: result.isError === true,
    };
  };
};

const repoFrame = (path: string, ref?: string | null) => ({
  label: 'Feature map',
  kind: 'repo',
  repo: { projectId: world.project, path, ...(ref === undefined ? {} : { ref }) },
});

const created = async (
  call: Awaited<ReturnType<typeof agent>>,
  frame: object,
): Promise<{ id: string; frameId: string }> => {
  const result = await call('artifact_create', { title: 'Map', projectId: null, frames: [frame] });
  expect(result.error).toBe(false);
  return {
    id: /Created artifact ([0-9a-f-]{36})/.exec(result.text)?.[1] ?? '',
    frameId: /Frame ([0-9a-f-]{36})/.exec(result.text)?.[1] ?? '',
  };
};

const viewed = async (id: string, user = world.user) => {
  const detail = await h.api(user, 'GET', `${api}/artifacts/${id}`);
  expect(detail.status).toBe(200);
  return detail.json.frames[0] as {
    content: string;
    kind: string;
    repo: { sha: string | null; problem: string | null; path: string; ref: string | null };
  };
};

describe('a repo-linked frame shows its file live', () => {
  // Bug caught: a frame that stores the file when it is made (stale after the next commit, so the
  // owner reviews old proof), or shows content with no commit sha, or repoints without a version.
  test('shows content and sha, follows a new commit with no publish step, and repoints', async () => {
    await freshProject();
    const call = await agent();
    const { id, frameId } = await created(call, repoFrame('docs/map.html'));

    const first = await viewed(id);
    expect(first).toMatchObject({ kind: 'repo', content: '<h1>map one</h1>' });
    expect(first.repo).toMatchObject({ sha: await tipOfMain(), problem: null, ref: null });
    const firstSha = first.repo.sha;

    await commitToBranch(world.repo, 'main', {
      'docs/map.html': '<h1>map two</h1>',
      'docs/other.md': '# other',
    });
    const second = await viewed(id);
    expect(second.content).toBe('<h1>map two</h1>');
    expect(second.repo.sha).toBe(await tipOfMain());
    expect(second.repo.sha).not.toBe(firstSha);

    const moved = await call('artifact_update', {
      artifact: id,
      update: [{ frame: frameId, repo: { path: 'docs/other.md', ref: 'main' } }],
    });
    expect(moved.error).toBe(false);
    expect(moved.text).toContain('version 2');
    expect(await viewed(id)).toMatchObject({
      content: '# other',
      repo: { path: 'docs/other.md', ref: 'main' },
    });

    const read = await call('artifact_read', { artifact: id });
    expect(read.text).toContain('repo frame:');
    expect(read.text).toContain('docs/other.md');
    expect(read.text).toContain(`commit ${await tipOfMain()}`);
    expect(read.text).toContain('# other');
  });
});

describe('what is refused', () => {
  // High: untrusted input. Bugs caught: a path that names nothing accepted and shown as an empty
  // file, a refusal that does not name path and ref, a file over the cap shown cut, a project of
  // another user readable through a frame, and content or edits written onto a frame that shows a file.
  test('High: a missing path, an over-cap file, a stranger project, content on a repo frame', async () => {
    await freshProject();
    const call = await agent();
    await commitToBranch(world.repo, 'main', {
      'big/at-cap.txt': 'a'.repeat(2 * MIB),
      'big/over-cap.txt': 'a'.repeat(2 * MIB + 1),
    });

    const missing = await call('artifact_create', {
      title: 'Map',
      projectId: null,
      frames: [repoFrame('docs/nowhere.html', 'main')],
    });
    expect(missing.error).toBe(true);
    expect(missing.text).toContain('docs/nowhere.html');
    expect(missing.text).toContain('"main"');

    const atCap = await created(call, repoFrame('big/at-cap.txt'));
    expect((await viewed(atCap.id)).content).toHaveLength(2 * MIB);

    const over = await call('artifact_create', {
      title: 'Map',
      projectId: null,
      frames: [repoFrame('big/over-cap.txt')],
    });
    expect(over.error).toBe(true);
    expect(over.text).toContain('2 MB read cap');
    expect(over.text).toContain('big/over-cap.txt');

    const stranger = await h.newUser();
    const strangerProject = await h.newHubProject(stranger, 'Not yours');
    const foreign = await call('artifact_create', {
      title: 'Map',
      projectId: null,
      frames: [
        {
          ...repoFrame('docs/map.html'),
          repo: { projectId: strangerProject.id, path: 'docs/map.html' },
        },
      ],
    });
    expect(foreign.error).toBe(true);
    expect(foreign.text).toContain(`No project ${strangerProject.id}`);

    const mapped = await created(call, repoFrame('docs/map.html'));
    const content = await call('artifact_update', {
      artifact: mapped.id,
      update: [{ frame: mapped.frameId, content: 'typed over the file' }],
    });
    expect(content.error).toBe(true);
    expect(content.text).toContain('repo link');
    expect((await viewed(mapped.id)).content).toBe('<h1>map one</h1>');
  });
});

describe('a link that stops resolving after creation', () => {
  // Bug caught: the viewer's whole artifact read failing (or showing the old file) when the path or
  // project a frame points at is gone, so the owner loses the other frames and cannot tell why.
  test('the artifact still reads and the frame says why, naming path and ref', async () => {
    await freshProject();
    const call = await agent();
    const { id, frameId } = await created(call, repoFrame('docs/map.html', 'main'));

    await removeOnMain('docs/map.html');
    const gone = await viewed(id);
    expect(gone.content).toBe('');
    expect(gone.repo.sha).toBe(await tipOfMain());
    expect(gone.repo.problem).toContain('Nothing at path "docs/map.html"');
    expect(gone.repo.problem).toContain('"main"');
    expect((await call('artifact_read', { artifact: id })).text).toContain(
      'Not shown: Nothing at path',
    );

    const renamed = await call('artifact_update', {
      artifact: id,
      update: [{ frame: frameId, label: 'Renamed' }],
    });
    expect(renamed.error).toBe(false);

    const { deleteProject } = await import('../modules/projects/projects');
    await deleteProject(world.user, world.project);
    const orphaned = await viewed(id);
    expect(orphaned.repo.problem).toContain('deleted');
    expect(orphaned.repo.problem).toBe('The project this frame pointed at was deleted');
  });
});
