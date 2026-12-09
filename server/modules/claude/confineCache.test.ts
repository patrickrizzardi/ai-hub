import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_REDACTION } from '../secrets/redact';
import { makeScratch } from '../projects/workspace';
import type { ProjectCacheLaunch } from '../sandbox/projectCache';
import { confinedSpawn } from './confine';

const previous = Bun.env['PROJECTS_ROOT'];
let projects = '';

beforeEach(async () => {
  projects = await mkdtemp(join(tmpdir(), 'confine-cache-'));
  Bun.env['PROJECTS_ROOT'] = projects;
});

afterEach(async () => {
  if (previous === undefined) delete Bun.env['PROJECTS_ROOT'];
  else Bun.env['PROJECTS_ROOT'] = previous;
  await rm(projects, { recursive: true, force: true });
});

test("High: the launch's project cache is told the sandbox process it must outlive, so its .cache is published only after that process exits", () => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  const attached: Array<unknown> = [];
  const cache: ProjectCacheLaunch = {
    dir: join(projects, 'cache'),
    dotCacheDir: join(projects, 'dot-cache'),
    attach: (sandbox) => attached.push(sandbox),
    release: async () => Promise.resolve(),
  };
  const cwd = makeScratch(crypto.randomUUID());
  const spawned = confinedSpawn(cwd, {
    readOnly: false,
    token: 'unused',
    redactor: NO_REDACTION,
    projectCache: cache,
  })({
    command: '/bin/true',
    args: [],
    env: { HOME: '/home/agent' },
    signal: new AbortController().signal,
  });
  expect(attached).toEqual([spawned]);
  spawned.kill('SIGKILL');
  logged.mockRestore();
});
