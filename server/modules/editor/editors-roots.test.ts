import { expect, test } from 'bun:test';
import type { EditorView } from '../../../shared/validation/Editor';
import { fakeClock } from '../../test/fakeClock';
import { sandboxArgs } from '../sandbox/bwrap';
import { rootBinds } from './access';
import type { BoundRoot, PlaceRoot } from './access';
import { createEditors } from './editors';
import type { EditorLaunch, RunningEditor } from './launch';
import { renderWorkspace } from './workspace';

/*
 * Which roots of a project's editor are writable, and what changes that (editors.ts, access.ts).
 * High tier: this is the authorization decision that keeps an agent's worktree out of the owner's
 * editor and terminal, and the lock state behind it. The launch is a stand-in that is ready at once
 * and records the roots it was given (with their access: what the sandbox binds); the clock is a
 * fake one. The kernel's own enforcement of a read-only bind is not tested here (docs/editor.md,
 * "Not proven").
 */

const PROJECT = 7;
const OWNER_USER = 3;
const ORIGIN = 'http://editor.test';

const ownerRoot: PlaceRoot = {
  worktreeId: 1,
  path: '/w/owner',
  branch: 'main',
  ownerWorktree: true,
};
const agentRoot: PlaceRoot = {
  worktreeId: 2,
  path: '/w/agent',
  branch: 'agent-a',
  ownerWorktree: false,
};
const lateRoot: PlaceRoot = {
  worktreeId: 3,
  path: '/w/late',
  branch: 'agent-b',
  ownerWorktree: false,
};

const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

interface Rig {
  editors: ReturnType<typeof createEditors>;
  launches: Array<EditorLaunch>;
  stops: Array<string>;
  workspaces: Array<ReadonlyArray<BoundRoot>>;
  pushed: Array<EditorView>;
  // the worktrees the place stub reports as the project's live ones
  live: Array<PlaceRoot>;
  // makes the next launch fail
  failNextLaunch: () => void;
}

const rig = (): Rig => {
  const launches: Array<EditorLaunch> = [];
  const stops: Array<string> = [];
  const workspaces: Array<ReadonlyArray<BoundRoot>> = [];
  const pushed: Array<EditorView> = [];
  const live = [ownerRoot, agentRoot];
  let failing = false;
  const editors = createEditors({
    clock: fakeClock(),
    idleMinutes: () => 30,
    origin: (projectId) => `http://p${projectId}.editor.test`,
    place: async () => Promise.resolve({ gitDir: '/r', roots: [...live] }),
    writeWorkspace: async (_, roots) => {
      workspaces.push(roots);
      return Promise.resolve();
    },
    publish: (_, view) => {
      pushed.push(view);
    },
    launch: async (launch): Promise<RunningEditor> => {
      launches.push(launch);
      if (failing) {
        failing = false;
        return Promise.reject(new Error('the stand-in launch failed'));
      }
      const ended = Promise.withResolvers<string>();
      return Promise.resolve({
        socket: '/s',
        ended: ended.promise,
        stop: async () => {
          stops.push(launch.launchId);
          ended.resolve('stopped');
          return Promise.resolve();
        },
      });
    },
  });
  return {
    editors,
    launches,
    stops,
    workspaces,
    pushed,
    live,
    failNextLaunch: () => {
      failing = true;
    },
  };
};

const opened = async (): Promise<Rig> => {
  const subject = rig();
  await subject.editors.open(OWNER_USER, PROJECT);
  await settle();
  return subject;
};

const accessByWorktree = (roots: ReadonlyArray<{ worktreeId: number; access: string }>) =>
  Object.fromEntries(roots.map((root) => [root.worktreeId, root.access]));

// bug caught: an agent's worktree opened writable, or the owner's own opened read-only
test('a fresh editor binds the owner worktree rw and every agent worktree ro', async () => {
  const { editors, launches } = await opened();
  expect(accessByWorktree(launches[0]?.roots ?? [])).toEqual({ 1: 'rw', 2: 'ro' });
  const view = editors.statusOf(OWNER_USER, PROJECT);
  expect(view.state).toBe('ready');
  expect(view.roots.map((root) => [root.worktreeId, root.access, root.attached])).toEqual([
    [1, 'rw', true],
    [2, 'ro', true],
  ]);
});

// bug caught: unlock changing no bind (the lock only cosmetic), or the restart moving the origin so
// the browser's VS Code state for the workspace is lost, or the old process left running
test('unlock restarts the editor with that root rw on the same origin, and lock takes it back', async () => {
  const { editors, launches, stops } = await opened();
  const firstUrl = editors.statusOf(OWNER_USER, PROJECT).url;
  const unlocked = await editors.unlock(OWNER_USER, PROJECT, agentRoot.worktreeId);
  await settle();
  expect(launches).toHaveLength(2);
  expect(stops).toEqual([launches[0]?.launchId ?? '']);
  expect(accessByWorktree(launches[1]?.roots ?? [])).toEqual({ 1: 'rw', 2: 'rw' });
  expect(unlocked.url).not.toBe(firstUrl);
  expect(unlocked.url?.startsWith(`${ORIGIN.replace('//', `//p${PROJECT}.`)}/`)).toBe(true);
  expect(firstUrl?.startsWith(`${ORIGIN.replace('//', `//p${PROJECT}.`)}/`)).toBe(true);
  const locked = await editors.lock(OWNER_USER, PROJECT, agentRoot.worktreeId);
  await settle();
  expect(accessByWorktree(launches[2]?.roots ?? [])).toEqual({ 1: 'rw', 2: 'ro' });
  expect(locked.roots.find((root) => root.worktreeId === 2)?.access).toBe('ro');
});

// bug caught: a repeated click restarting the editor (and killing its terminals) for nothing
test('unlock, lock and attach that change nothing restart nothing', async () => {
  const { editors, launches } = await opened();
  await editors.lock(OWNER_USER, PROJECT, agentRoot.worktreeId);
  await editors.attach(OWNER_USER, PROJECT);
  await editors.unlock(OWNER_USER, PROJECT, agentRoot.worktreeId);
  await settle();
  await editors.unlock(OWNER_USER, PROJECT, agentRoot.worktreeId);
  await settle();
  expect(launches).toHaveLength(2);
});

// bug caught: the owner's worktree lockable; a stranger or an unknown id changing another's binds;
// a restart of an editor that is not running
test.each<[string, (rigged: Rig) => Promise<unknown>, string]>([
  [
    'an owner worktree is never locked',
    async (r) => r.editors.lock(OWNER_USER, PROJECT, 1),
    'conflict',
  ],
  [
    'an owner worktree needs no unlock',
    async (r) => r.editors.unlock(OWNER_USER, PROJECT, 1),
    'conflict',
  ],
  ['an unknown worktree', async (r) => r.editors.unlock(OWNER_USER, PROJECT, 99), 'notFound'],
  ['another user', async (r) => r.editors.unlock(OWNER_USER + 1, PROJECT, 2), 'notFound'],
  ['another project', async (r) => r.editors.unlock(OWNER_USER, PROJECT + 1, 2), 'notFound'],
  [
    'a stopped editor',
    async (r) => {
      await r.editors.stop(OWNER_USER, PROJECT);
      return r.editors.unlock(OWNER_USER, PROJECT, 2);
    },
    'notFound',
  ],
])('unlock refuses: %s', async (_, act, kind) => {
  const subject = await opened();
  const before = subject.launches.length;
  const refused = await act(subject).then(
    () => null,
    (error: unknown) => error,
  );
  expect((refused as { kind?: string } | null)?.kind).toBe(kind);
  expect(subject.launches).toHaveLength(before);
});

// bug caught: an unlock outliving its editor, so a reopened editor hands an agent's worktree to the
// owner's terminal without the owner asking again (fail-safe: every stop locks everything)
test('after a stop a reopened editor has every agent worktree locked', async () => {
  const subject = await opened();
  await subject.editors.unlock(OWNER_USER, PROJECT, agentRoot.worktreeId);
  await settle();
  expect(accessByWorktree(subject.launches[1]?.roots ?? [])[agentRoot.worktreeId]).toBe('rw');
  await subject.editors.stop(OWNER_USER, PROJECT);
  await subject.editors.open(OWNER_USER, PROJECT);
  await settle();
  expect(accessByWorktree(subject.launches[2]?.roots ?? [])[agentRoot.worktreeId]).toBe('ro');
});

// bug caught: a failed restart keeping the unlock, so opening the editor again binds rw unasked
test('a failed editor opened again has every agent worktree locked', async () => {
  const subject = await opened();
  subject.live.push(lateRoot);
  await subject.editors.worktreeAdded(PROJECT, lateRoot);
  await subject.editors.unlock(OWNER_USER, PROJECT, agentRoot.worktreeId);
  await settle();
  subject.failNextLaunch();
  await subject.editors.unlock(OWNER_USER, PROJECT, lateRoot.worktreeId);
  await settle();
  expect(subject.editors.statusOf(OWNER_USER, PROJECT).state).toBe('failed');
  await subject.editors.open(OWNER_USER, PROJECT);
  await settle();
  expect(accessByWorktree(subject.launches.at(-1)?.roots ?? [])).toEqual({
    1: 'rw',
    2: 'ro',
    3: 'ro',
  });
});

// bug caught: a worktree made after the launch bound without the owner's attach (or never attachable)
test('a worktree made after the launch is not attached until attach, then binds ro', async () => {
  const { editors, launches, live } = await opened();
  live.push(lateRoot);
  await editors.worktreeAdded(PROJECT, lateRoot);
  const before = editors.statusOf(OWNER_USER, PROJECT);
  expect(before.roots.find((root) => root.worktreeId === 3)).toMatchObject({
    attached: false,
    access: 'ro',
  });
  expect(launches).toHaveLength(1);
  const after = await editors.attach(OWNER_USER, PROJECT);
  await settle();
  expect(launches).toHaveLength(2);
  expect(accessByWorktree(launches[1]?.roots ?? [])).toEqual({ 1: 'rw', 2: 'ro', 3: 'ro' });
  expect(after.roots.every((root) => root.attached)).toBe(true);
});

// bug caught: a removal stopping or restarting the editor (the owner loses terminals and unsaved
// work), or leaving the gone folder in the workspace file
test('a removed worktree leaves the workspace file with no stop and no restart', async () => {
  const { editors, launches, stops, workspaces } = await opened();
  await editors.worktreeRemoved(PROJECT, agentRoot.worktreeId);
  expect(launches).toHaveLength(1);
  expect(stops).toEqual([]);
  expect(workspaces.at(-1)?.map((root) => root.worktreeId)).toEqual([1]);
  const view = editors.statusOf(OWNER_USER, PROJECT);
  expect(view.state).toBe('ready');
  expect(view.roots.map((root) => root.worktreeId)).toEqual([1]);
});

// bug caught: a not-yet-attached worktree's removal rewriting the file, or its removal leaving a
// root in the view that can never attach
test('a removed worktree that was never attached leaves the view and touches no file', async () => {
  const { editors, workspaces, live } = await opened();
  live.push(lateRoot);
  await editors.worktreeAdded(PROJECT, lateRoot);
  const written = workspaces.length;
  await editors.worktreeRemoved(PROJECT, lateRoot.worktreeId);
  expect(workspaces).toHaveLength(written);
  expect(editors.statusOf(OWNER_USER, PROJECT).roots.map((root) => root.worktreeId)).toEqual([
    1, 2,
  ]);
});

// bug caught (data loss): a removal of a read-write root while the editor still holds it, so a save
// lands between the removal's loss check and its delete. The editor must be restarted without the
// root, and the old process gone, before detachRoot answers.
test.each<[string, number, (rigged: Rig) => Promise<void>]>([
  ['the owner worktree', ownerRoot.worktreeId, async () => Promise.resolve()],
  [
    'an unlocked agent worktree',
    agentRoot.worktreeId,
    async (r) => {
      await r.editors.unlock(OWNER_USER, PROJECT, agentRoot.worktreeId);
      await settle();
    },
  ],
])('removing %s restarts the editor without that root first', async (_, worktreeId, prepare) => {
  const subject = await opened();
  await prepare(subject);
  const running = subject.launches.at(-1);
  const detached = await subject.editors.detachRoot(PROJECT, worktreeId);
  // the old process is already gone when it answers
  expect(detached).toBe(true);
  expect(subject.stops).toContain(running?.launchId ?? '');
  await settle();
  const last = subject.launches.at(-1);
  expect(last?.launchId).not.toBe(running?.launchId);
  expect(last?.roots.map((root) => root.worktreeId)).not.toContain(worktreeId);
  const view = subject.editors.statusOf(OWNER_USER, PROJECT);
  expect(view.state).toBe('ready');
  expect(view.roots.find((root) => root.worktreeId === worktreeId)?.attached).toBe(false);
});

// bug caught: a read-only root restarting the editor for its removal (it cannot be saved into, so
// it drops live), or the removal's own restart taking the editor down for good when it is the last
// root, or a refused removal leaving the root unattachable
test('a read-only root, the last root, and a refused removal', async () => {
  const subject = await opened();
  expect(await subject.editors.detachRoot(PROJECT, agentRoot.worktreeId)).toBe(false);
  expect(await subject.editors.detachRoot(PROJECT + 1, ownerRoot.worktreeId)).toBe(false);
  expect(subject.launches).toHaveLength(1);

  // the removal was refused after the restart: the root is live again and an attach binds it
  await subject.editors.detachRoot(PROJECT, ownerRoot.worktreeId);
  await settle();
  await subject.editors.attach(OWNER_USER, PROJECT);
  await settle();
  expect(accessByWorktree(subject.launches.at(-1)?.roots ?? [])).toEqual({ 1: 'rw', 2: 'ro' });

  // the only root: nothing to restart with, the editor stops
  subject.live.splice(1, 1);
  await subject.editors.worktreeRemoved(PROJECT, agentRoot.worktreeId);
  expect(await subject.editors.detachRoot(PROJECT, ownerRoot.worktreeId)).toBe(true);
  expect(subject.pushed.at(-1)?.state).toBe('stopped');
});

// bug caught: a project's delete leaving its editor (and its binds) running
test('stopProject stops the editor and tells its owner', async () => {
  const { editors, stops, launches, pushed } = await opened();
  await editors.stopProject(PROJECT, 'Its project was deleted');
  expect(stops).toEqual([launches[0]?.launchId ?? '']);
  expect(pushed.at(-1)?.state).toBe('stopped');
  expect(() => editors.statusOf(OWNER_USER, PROJECT)).toThrow();
});

// bug caught: a read-only root bound writable in the sandbox (the kernel line the whole design rests
// on), or a locked root's name in the workspace not saying so
test('the roots become --ro-bind and --bind arguments, and the workspace names them', () => {
  const roots: Array<BoundRoot> = [
    { ...agentRoot, access: 'ro' },
    { ...ownerRoot, access: 'rw' },
    { ...lateRoot, access: 'ro' },
  ];
  const { cwd, binds } = rootBinds(roots);
  expect(cwd).toEqual({ path: '/w/owner', readOnly: false });
  const args = sandboxArgs({
    cwd: cwd.path,
    readOnly: cwd.readOnly,
    network: { dir: '/n', relay: '/n/relay.ts', proxy: { port: 1, socket: '/n/p' }, services: [] },
    home: '/home/x',
    scratch: '/scratch',
    binds,
    command: 'editor',
  });
  const mounts = args.flatMap((arg, index) =>
    arg === '--ro-bind' || arg === '--bind' ? [`${arg} ${args[index + 1] ?? ''}`] : [],
  );
  expect(mounts).toContain('--ro-bind /w/agent');
  expect(mounts).toContain('--ro-bind /w/late');
  expect(mounts).toContain('--bind /w/owner');
  expect(mounts).not.toContain('--bind /w/agent');
  expect(JSON.parse(renderWorkspace(roots)).settings).toEqual({
    'files.readonlyInclude': { '/w/agent/**': true, '/w/late/**': true },
  });
  expect(JSON.parse(renderWorkspace([{ ...ownerRoot, access: 'rw' }])).settings).toBeUndefined();
  expect(JSON.parse(renderWorkspace(roots)).folders).toEqual([
    { path: '/w/agent', name: 'agent-a (read-only)' },
    { path: '/w/owner', name: 'main' },
    { path: '/w/late', name: 'agent-b (read-only)' },
  ]);
});
