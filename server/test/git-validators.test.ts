import { describe, expect, test } from 'bun:test';
import { isBranchName } from '../../shared/validation/Worktree';
import { checkPath, TRAILER } from '../modules/sessions/hubGitContext';

/*
 * The checks every agent-named value passes before it reaches git (shared/validation/Worktree.ts
 * isBranchName, sessions/hubGitContext.ts checkPath and TRAILER). High tier (untrusted input that
 * becomes a ref, a pathspec or a commit message): each table walks the edges of its rule, each
 * row a value one character away from the other side.
 */

describe('isBranchName', () => {
  // Bug caught: a name git reads as an option, a revision expression, a path outside refs/heads,
  // or a ref git itself refuses (so a create or push fails half done), or HEAD, which git reads as
  // the current commit. Tier: High.
  test.each([
    ['agent/fix-login', true],
    ['a', true],
    ['v1.2_x/y-z', true],
    ['a'.repeat(200), true],
    ['a'.repeat(201), false],
    ['', false],
    ['-x', false],
    ['x.', false],
    ['x/', false],
    ['a//b', false],
    ['a..b', false],
    ['.hidden', false],
    ['a/.hidden', false],
    ['x.lock', false],
    ['a.lock/b', false],
    ['a.locker', true],
    // git reads HEAD as the current commit, never as a branch of that name
    ['HEAD', false],
    ['HEADS', true],
    ['a b', false],
    ['a:b', false],
    ['a~1', false],
    ['a^', false],
    ['a@{1}', false],
    ['a\nb', false],
  ])('%j -> %p', (name, allowed) => {
    expect(isBranchName(name)).toBe(allowed);
  });
});

describe('checkPath', () => {
  // Bug caught: a path that leaves the worktree (.., absolute), reaches the repository's own files
  // (a .git segment) or is cut short at a NUL, passed to git as a pathspec. Tier: High.
  test.each([
    ['src/a.ts', 'src/a.ts'],
    ['./a.ts', 'a.ts'],
    ['a/../b.ts', 'b.ts'],
    ['.gitignore', '.gitignore'],
    ['.github/workflows/ci.yml', '.github/workflows/ci.yml'],
    ['..', null],
    ['../x', null],
    ['a/../../x', null],
    ['/etc/passwd', null],
    ['a\0b', null],
    ['', null],
    ['.git', null],
    ['.git/config', null],
    ['a/.git/hooks/pre-commit', null],
  ])('%j -> %j', (path, clean) => {
    if (clean === null) expect(() => checkPath(path)).toThrow('is not one in your worktree');
    else expect(checkPath(path)).toBe(clean);
  });
});

describe('a commit trailer', () => {
  // Bug caught: a trailer that carries a newline, writing more lines (another trailer, a forged
  // sign-off) into the commit message than the one the agent was allowed. Tier: High.
  test.each([
    ['Co-Authored-By: Owner <owner@example.com>', true],
    [`K${'a'.repeat(59)}: v`, true],
    [`K${'a'.repeat(60)}: v`, false],
    [`Key: ${'v'.repeat(500)}`, true],
    [`Key: ${'v'.repeat(501)}`, false],
    ['Key: v\nSigned-off-by: Someone <s@example.com>', false],
    ['Key: v\rX', false],
    ['Key: v\n', false],
    ['Key: ', false],
    ['Key:v', false],
    ['1Key: v', false],
    ['-Key: v', false],
    ['Ke y: v', false],
  ])('%j -> %p', (trailer, allowed) => {
    expect(TRAILER.test(trailer)).toBe(allowed);
  });
});
