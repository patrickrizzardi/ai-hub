import { expect, test } from 'bun:test';
import { insideWorktree, isPresenceTool, isWriteTool, presenceTargetOf } from './toolPresence';

/*
 * What a tool call says about a file in the worktree. High tier (untrusted input: a tool call's path
 * decides which worktree file is shown as read or edited, and a path outside the worktree must
 * never be).
 */

const ROOT = '/worktrees/abc';

// Catches: a tool that is not presence (Bash) read as one, or a presence tool left out.
test.each([
  ['Read', true],
  ['NotebookRead', true],
  ['Edit', true],
  ['MultiEdit', true],
  ['Write', true],
  ['NotebookEdit', true],
  ['Grep', true],
  ['Glob', true],
  ['Bash', false],
  ['mcp__hub__git_commit', false],
  ['read', false],
])('%s is a presence tool: %p', (name, expected) => {
  expect(isPresenceTool(name)).toBe(expected);
});

test('only the editing tools are write tools', () => {
  expect(['Read', 'Grep', 'Glob', 'NotebookRead'].some(isWriteTool)).toBe(false);
  expect(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].every(isWriteTool)).toBe(true);
});

// Catches: reading and editing swapped, the notebook path field missed, a relative path not read
// against the worktree.
test.each([
  ['Read', { file_path: `${ROOT}/a.ts` }, 'reading', `${ROOT}/a.ts`],
  ['NotebookRead', { notebook_path: `${ROOT}/n.ipynb` }, 'reading', `${ROOT}/n.ipynb`],
  [
    'Edit',
    { file_path: `${ROOT}/a.ts`, old_string: 'x', new_string: 'y' },
    'editing',
    `${ROOT}/a.ts`,
  ],
  ['MultiEdit', { file_path: `${ROOT}/src/b.ts`, edits: [] }, 'editing', `${ROOT}/src/b.ts`],
  ['Write', { file_path: 'src/new.ts', content: '' }, 'editing', `${ROOT}/src/new.ts`],
  ['NotebookEdit', { notebook_path: `${ROOT}/n.ipynb` }, 'editing', `${ROOT}/n.ipynb`],
] as const)('a %s call is %s of its file', (name, input, kind, absolutePath) => {
  expect(presenceTargetOf(name, input, ROOT)).toEqual({
    kind,
    absolutePath,
    mustBeSingleFile: false,
  });
});

// Catches: a Grep over the whole worktree or a Glob that can match many files shown as reading one
// file. Only a single-file target counts.
test('Grep counts only with a path, and Glob only with a pattern naming one file', () => {
  expect(presenceTargetOf('Grep', { pattern: 'x' }, ROOT)).toBeNull();
  expect(presenceTargetOf('Grep', { pattern: 'x', path: `${ROOT}/a.ts` }, ROOT)).toEqual({
    kind: 'reading',
    absolutePath: `${ROOT}/a.ts`,
    mustBeSingleFile: true,
  });
  expect(presenceTargetOf('Glob', { pattern: '**/*.ts' }, ROOT)).toBeNull();
  expect(presenceTargetOf('Glob', { pattern: 'src/{a,b}.ts' }, ROOT)).toBeNull();
  expect(presenceTargetOf('Glob', { pattern: 'src/a.ts' }, ROOT)).toEqual({
    kind: 'reading',
    absolutePath: `${ROOT}/src/a.ts`,
    mustBeSingleFile: true,
  });
  expect(presenceTargetOf('Glob', { pattern: 'a.ts', path: 'src' }, ROOT)?.absolutePath).toBe(
    `${ROOT}/src/a.ts`,
  );
});

// Catches: a crash or a bogus entry from an input that is not an object or lacks its path.
test.each([[null], [undefined], ['x'], [3], [[]], [{}], [{ file_path: '' }], [{ file_path: 7 }]])(
  'the input %j names no file',
  (input) => {
    expect(presenceTargetOf('Read', input, ROOT)).toBeNull();
    expect(presenceTargetOf('Edit', input, ROOT)).toBeNull();
  },
);

// Catches: the worktree's own folder, a parent, a sibling worktree whose name starts the same, and a
// path that climbs out and back in being let through or mangled.
test.each([
  [`${ROOT}/a.ts`, 'a.ts'],
  [`${ROOT}/src/../src/a.ts`, 'src/a.ts'],
  [`${ROOT}/..x/a.ts`, '..x/a.ts'],
  [ROOT, null],
  ['/worktrees', null],
  [`${ROOT}-other/a.ts`, null],
  [`${ROOT}/../other/a.ts`, null],
  ['/etc/passwd', null],
  [`${ROOT}/src/../../etc/passwd`, null],
])('the path %s is inside the worktree as %p', (absolutePath, expected) => {
  expect(insideWorktree(ROOT, absolutePath)).toBe(expected);
});

// Catches: the path the agent sees (/work/repo) read as outside the worktree, which hides its reads
// and edits from the live view.
test('a path under /work/repo is the worktree file, for every presence tool', () => {
  const previous = Bun.env['WORKTREES_ROOT'];
  Bun.env['WORKTREES_ROOT'] = '/tmp/presence-root';
  try {
    const root = '/tmp/presence-root/0f8f7c2e-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
    expect(presenceTargetOf('Edit', { file_path: '/work/repo/src/a.ts' }, root)?.absolutePath).toBe(
      `${root}/src/a.ts`,
    );
    expect(presenceTargetOf('Grep', { pattern: 'x', path: '/work/repo/a.ts' }, root)).toEqual({
      kind: 'reading',
      absolutePath: `${root}/a.ts`,
      mustBeSingleFile: true,
    });
    expect(
      presenceTargetOf('Glob', { pattern: 'a.ts', path: '/work/repo/src' }, root)?.absolutePath,
    ).toBe(`${root}/src/a.ts`);
    const outside = presenceTargetOf('Read', { file_path: '/work/repo/../x.ts' }, root);
    expect(insideWorktree(root, outside?.absolutePath ?? '')).toBeNull();
  } finally {
    if (previous === undefined) delete Bun.env['WORKTREES_ROOT'];
    else Bun.env['WORKTREES_ROOT'] = previous;
  }
});
