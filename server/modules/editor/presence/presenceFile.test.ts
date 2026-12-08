import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as v from 'valibot';
import { assignLanes } from '../../../../shared/utils/lanes';
import { EditorPresenceFileSchema } from '../../../../shared/validation/EditorPresence';
import type { PresenceEntry } from '../../../../shared/validation/LiveWork';
import type { BoundRoot } from '../access';
import { projectPresenceDir, projectPresenceFile } from '../paths';
import { renderPresenceFile, writePresenceFile } from './presenceFile';

/*
 * The presence file the hub writes for a project's editor (presenceFile.ts). Its content is the
 * contract the extension reads (EditorPresence.ts), and a write that can be seen half done shows the
 * owner wrong presence or a "paused" status.
 */

const NOW = Date.parse('2026-12-08T10:00:00.000Z');
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();

const root = (worktreeId: number, ownerWorktree: boolean, access: 'rw' | 'ro'): BoundRoot => ({
  worktreeId,
  path: `/worktrees/w${worktreeId}`,
  branch: `branch-${worktreeId}`,
  ownerWorktree,
  access,
});

const entry = (
  worktreeId: number,
  path: string,
  kind: 'editing' | 'reading',
  seconds: number,
): PresenceEntry => ({
  worktreeId,
  sessionId: `session-${worktreeId}`,
  agentName: `Agent ${worktreeId}`,
  path,
  kind,
  line: kind === 'editing' ? 7 : null,
  at: ago(seconds),
});

const lanes = [
  { id: 1, mine: true, who: null },
  { id: 2, mine: false, who: 'Frontend Engineer' },
  { id: 3, mine: false, who: 'Front End Fixer' },
  { id: 4, mine: false, who: 'Late Worktree' },
];

// High tier (the contract between the hub and the extension). Catches: a lane that differs from the
// client's for the same worktree, an expired or unbound worktree's entry in the file, a session id
// leaking into it, and a file the extension's own schema refuses.
test('the file holds the bound roots with the client lanes and only the entries still held', () => {
  const content = renderPresenceFile({
    now: NOW,
    lanes,
    roots: [root(1, true, 'rw'), root(2, false, 'ro'), root(3, false, 'rw')],
    held: [
      entry(2, 'a.ts', 'editing', 14),
      entry(2, 'b.ts', 'reading', 9),
      entry(3, 'c.ts', 'reading', 1),
      // worktree 4 is known but not bound: no folder for its entries
      entry(4, 'd.ts', 'editing', 1),
    ],
  });
  expect(v.safeParse(EditorPresenceFileSchema, content).success).toBe(true);
  const clientLanes = assignLanes(lanes);
  expect(content.roots.map(({ worktreeId, lane }) => [worktreeId, lane])).toEqual(
    [1, 2, 3].map((id) => [id, clientLanes.get(id)?.monogram ?? '']),
  );
  expect(content.roots[1]).toEqual({
    folder: '/worktrees/w2',
    worktreeId: 2,
    lane: 'FE',
    laneColour: '#5b8def',
    agentName: 'Frontend Engineer',
    access: 'ro',
  });
  expect(content.roots[0]).toMatchObject({ lane: 'YOU', agentName: null, access: 'rw' });
  // oldest first; b.ts (reading, 9 s) is past its 8 s hold; worktree 4 has no root
  expect(content.presence.map(({ path }) => path)).toEqual(['a.ts', 'c.ts']);
  expect(JSON.stringify(content)).not.toContain('session-');
});

let dataRoot = '';

beforeAll(async () => {
  dataRoot = await mkdtemp(join(tmpdir(), 'presence-file-'));
  Bun.env['EDITOR_DATA_ROOT'] = dataRoot;
});

afterAll(async () => {
  await rm(dataRoot, { recursive: true, force: true });
});

// High tier (data the extension reads while the hub writes). Catches: a write in place or a rename
// that exposes a partial file (the extension would read invalid JSON and show "paused"), a
// temporary file left behind in the folder the sandbox watches, and a lost final write.
test('a write replaces the file whole: a reader at any moment parses a complete file, and no temporary file stays', async () => {
  const project = 9;
  const big = (round: number): ReturnType<typeof renderPresenceFile> =>
    renderPresenceFile({
      now: NOW,
      lanes,
      roots: [root(1, true, 'rw')],
      held: Array.from({ length: 400 }, (_, index) =>
        entry(1, `dir/file-${round}-${index}.ts`, 'editing', 1),
      ),
    });
  await writePresenceFile(project, big(0));
  let writing = true;
  const reads: Array<string> = [];
  const reader = (async (): Promise<void> => {
    while (writing) {
      reads.push(await readFile(projectPresenceFile(project), 'utf8'));
    }
  })();
  for (let round = 1; round <= 40; round += 1) await writePresenceFile(project, big(round));
  writing = false;
  await reader;
  expect(reads.length).toBeGreaterThan(0);
  for (const text of reads) {
    expect(v.safeParse(EditorPresenceFileSchema, JSON.parse(text)).success).toBe(true);
  }
  const last = JSON.parse(await readFile(projectPresenceFile(project), 'utf8')) as {
    presence: Array<{ path: string }>;
  };
  expect(last.presence[0]?.path).toBe('dir/file-40-0.ts');
  expect(await readdir(projectPresenceDir(project))).toEqual(['presence.json']);
});
