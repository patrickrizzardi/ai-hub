import { expect, test } from 'bun:test';
import { sandboxArgs } from './bwrap';

const network = {
  dir: '/tmp/net',
  relay: '/app/relay.ts',
  proxy: { port: 3128, socket: '/tmp/net/proxy.sock' },
  services: [],
};

const spec = {
  cwd: '/worktrees/0f8f7c2e-1a2b-4c3d-8e4f-5a6b7c8d9e0f',
  readOnly: false,
  network,
  home: '/home/bun',
  scratch: '/tmp/agent-x',
  binds: [{ path: '/toolchains/.project-cache/3', readOnly: false, at: '/cache' }],
  command: '/usr/local/bin/claude',
};

const positionOf = (args: Array<string>, flag: string, source: string, at: string): number =>
  args.findIndex(
    (arg, position) => arg === flag && args[position + 1] === source && args[position + 2] === at,
  );

test('the project folder is mounted at its own path unless asked for another', () => {
  const args = sandboxArgs(spec);
  expect(positionOf(args, '--bind', spec.cwd, spec.cwd)).toBeGreaterThan(-1);
  const relayAt = args.indexOf(network.relay, args.indexOf('--chdir'));
  expect(args[relayAt + 1]).toBe(spec.cwd);
});

test('a worktree is mounted at /work/repo and still at its host path, so old paths in a resumed session resolve, the relay starts the command there, and a bind inside it comes after', () => {
  const args = sandboxArgs({
    ...spec,
    cwdAt: '/work/repo',
    insideProject: [
      {
        path: '/toolchains/.project-cache/3/worktree-dot-cache',
        readOnly: false,
        at: '/work/repo/.cache',
      },
    ],
  });
  const projectBind = positionOf(args, '--bind', spec.cwd, '/work/repo');
  const dotCache = positionOf(
    args,
    '--bind',
    '/toolchains/.project-cache/3/worktree-dot-cache',
    '/work/repo/.cache',
  );
  expect(projectBind).toBeGreaterThan(-1);
  expect(dotCache).toBeGreaterThan(projectBind);
  expect(positionOf(args, '--bind', spec.cwd, spec.cwd)).toBeGreaterThan(-1);
  const relayAt = args.indexOf(network.relay, args.indexOf('--chdir'));
  expect(args[relayAt + 1]).toBe('/work/repo');
  expect(args.indexOf('--remount-ro')).toBeGreaterThan(dotCache);
});

test('a read-only project is mounted read-only at both paths', () => {
  const args = sandboxArgs({ ...spec, cwdAt: '/work/repo', readOnly: true });
  expect(positionOf(args, '--ro-bind', spec.cwd, '/work/repo')).toBeGreaterThan(-1);
  expect(positionOf(args, '--ro-bind', spec.cwd, spec.cwd)).toBeGreaterThan(-1);
  expect(positionOf(args, '--bind', spec.cwd, spec.cwd)).toBe(-1);
  expect(positionOf(args, '--bind', spec.cwd, '/work/repo')).toBe(-1);
});

test("only the project's own cache is bound at /cache", () => {
  const args = sandboxArgs(spec);
  expect(positionOf(args, '--bind', '/toolchains/.project-cache/3', '/cache')).toBeGreaterThan(-1);
  expect(args.filter((arg) => arg.includes('.project-cache'))).toHaveLength(1);
});
