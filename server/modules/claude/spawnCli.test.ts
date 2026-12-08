import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import type { SessionStore } from '@anthropic-ai/claude-agent-sdk';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_REDACTION } from '../secrets/redact';
import { NO_TOOLCHAINS } from '../toolchains/launch';

let worktrees = '';
const previous = Bun.env['WORKTREES_ROOT'];

beforeEach(async () => {
  worktrees = await mkdtemp(join(tmpdir(), 'spawn-cli-'));
  Bun.env['WORKTREES_ROOT'] = worktrees;
});

afterEach(async () => {
  if (previous === undefined) delete Bun.env['WORKTREES_ROOT'];
  else Bun.env['WORKTREES_ROOT'] = previous;
  await rm(worktrees, { recursive: true, force: true });
});

const store: SessionStore = {
  append: async () => Promise.resolve(),
  load: async () => Promise.resolve(null),
};

const sdkCwdFor = async (cwd: string): Promise<unknown> => {
  const seen: { options: Record<string, unknown> } = { options: {} };
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: async (args: { options: Record<string, unknown> }) => {
      seen.options = args.options;
      return Promise.resolve({});
    },
  }));
  const { spawnCli } = await import('./spawnCli');
  await spawnCli(
    { userId: 1, id: crypto.randomUUID(), resume: true },
    { model: 'haiku', effort: 'low', cwd, title: 'cwd', tools: [], systemPrompt: '' },
    {},
    {
      abortController: new AbortController(),
      store,
      access: {
        token: 'unused',
        env: {},
        routes: [],
        redactor: NO_REDACTION,
        toolchains: NO_TOOLCHAINS,
        projectCache: null,
      },
    },
  );
  return seen.options['cwd'];
};

// Bug caught: the SDK keys the transcript it hands a resumed session (projects/<cwd>/<id>.jsonl) by
// the cwd it is given, while the CLI looks for it by the directory it runs in; a worktree at
// /work/repo inside the sandbox but at its host path in the SDK's options, and every resumed turn
// in a worktree finds no conversation.
test("a worktree session's SDK cwd is the path inside the sandbox, so a resume finds its transcript", async () => {
  const worktree = join(worktrees, '0f8f7c2e-1a2b-4c3d-8e4f-5a6b7c8d9e0f');
  expect(await sdkCwdFor(worktree)).toBe('/work/repo');
});

test('a cwd that is not a worktree reaches the SDK as it is', async () => {
  const workspace = join(worktrees, 'not-a-worktree');
  expect(await sdkCwdFor(workspace)).toBe(workspace);
});
