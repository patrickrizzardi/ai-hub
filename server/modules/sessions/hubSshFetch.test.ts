import { describe, expect, test } from 'bun:test';
import { copyFailure, localNameOf, pathProblem } from './hubSshFetch';

describe('High: localNameOf', () => {
  const names: Array<{ remote: string; local: string }> = [
    { remote: '/home/me/shot.png', local: 'shot.png' },
    { remote: 'C:\\Users\\me\\Pictures\\shot.png', local: 'shot.png' },
    { remote: '/shots/', local: 'shots' },
    { remote: '/a/b/..', local: 'file' },
    { remote: '/a/.hidden.png', local: 'hidden.png' },
    { remote: 'a b(1)$x.png', local: 'a_b_1__x.png' },
    { remote: '/', local: 'file' },
  ];
  test.each(names)(
    'High: names the copy of $remote $local (bug: a name that carries a folder, a dot-only part or a character the sandbox path should not hold lets a remote path choose where the copy is written, or names no usable file; a Windows backslash path (the box ssh_fetch is for) keeps its folders in the name)',
    ({ remote, local }) => {
      expect(localNameOf(remote)).toBe(local);
    },
  );

  test("High: cuts a long name to 100 characters and keeps its extension (bug: a name past what a file system holds fails the copy, or cuts the extension off, which is what tells Read and share_image the file's type)", () => {
    const name = localNameOf(`/x/${'y'.repeat(150)}.png`);
    expect(name).toHaveLength(100);
    expect(name.endsWith('.png')).toBe(true);
  });
});

describe('pathProblem', () => {
  const sent = ['/home/me/shot.png', 'C:/Users/me/shot.png', '~/shot.png', 'shot.png'];
  test('High: sends a Linux, a Windows, a home and a relative path (bug: a path the tool is for, a Windows one included, is refused as a wildcard or control character)', () => {
    expect(sent.map((path) => pathProblem(path))).toEqual(sent.map(() => null));
  });

  const refused: Array<{ name: string; path: string; says: RegExp }> = [
    { name: 'an empty path', path: '  ', says: /empty/ },
    { name: 'a path past 4096 characters', path: `/${'a'.repeat(4096)}`, says: /longer than 4096/ },
    { name: 'a line break', path: '/a\nb', says: /control character/ },
    { name: 'a NUL', path: '/a\u0000b', says: /control character/ },
    { name: 'a star', path: '/a/*.png', says: /wildcard/ },
    { name: 'a question mark', path: '/a/?.png', says: /wildcard/ },
    { name: 'a bracket', path: '/a/[ab].png', says: /wildcard/ },
  ];
  test.each(refused)('refuses $name, saying why', ({ path, says }) => {
    expect(pathProblem(path)).toMatch(says);
  });
});

describe('copyFailure', () => {
  const failures: Array<{ name: string; stderr: string; exitCode: number; says: RegExp }> = [
    {
      name: 'a missing file',
      stderr: 'scp: /x: No such file or directory',
      exitCode: 1,
      says: /there is no file at/,
    },
    {
      name: 'a Windows missing file',
      stderr: 'scp: C:/x: The system cannot find the path',
      exitCode: 1,
      says: /there is no file at/,
    },
    {
      name: 'a directory',
      stderr: 'scp: download: /x: not a regular file',
      exitCode: 1,
      says: /directory or not a regular file/,
    },
    {
      name: 'a refused read',
      stderr: 'scp: open remote "/x": Permission denied',
      exitCode: 1,
      says: /permission denied/,
    },
    {
      name: 'any other failure',
      stderr: 'scp: Connection closed\n',
      exitCode: 255,
      says: /copy failed \(exit code 255\): scp: Connection closed$/,
    },
    {
      name: 'a failure with no message',
      stderr: '',
      exitCode: 2,
      says: /copy failed \(exit code 2\)$/,
    },
    {
      name: 'an exit code 0 that is no file',
      stderr: '',
      exitCode: 0,
      says: /did not name exactly one regular file/,
    },
  ];
  test.each(failures)(
    'High: tells $name as its reason (bug: a failed copy is told as the wrong reason, or an exit code 0 that made no file is told as a success-like text; each row is one way scp or a Windows sftp-server words a failure)',
    ({ stderr, exitCode, says }) => {
      expect(copyFailure(stderr, exitCode, '/x')).toMatch(says);
    },
  );
});
