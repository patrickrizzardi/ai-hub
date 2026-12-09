import { describe, expect, it } from 'bun:test';

import type { RepoLink } from '../api/types';
import {
  formatClock,
  headStandingOf,
  pageKindOf,
  repoProblemNote,
  repoRenderOf,
} from './proofFrames';

const SHA = 'e40f9b2'.padEnd(40, '1');

const link = (overrides: Partial<RepoLink>): RepoLink => ({
  projectId: 7,
  projectName: 'thrively',
  path: 'docs/feature-map.md',
  ref: 'main',
  sha: SHA,
  problem: null,
  ...overrides,
});

describe('pageKindOf', () => {
  it('shows a repo frame by its path extension, and only a null problem is ok', () => {
    expect(pageKindOf({ kind: 'repo', repo: link({}) })).toBe('markdown');
    expect(pageKindOf({ kind: 'repo', repo: link({ path: 'site/index.html' }) })).toBe('html');
    expect(pageKindOf({ kind: 'repo', repo: link({ path: 'map.json' }) })).toBe('text');
    expect(
      pageKindOf({ kind: 'repo', repo: link({ problem: 'Nothing at path "a" at "main"' }) }),
    ).toBe('repoProblem');
    expect(pageKindOf({ kind: 'repo', repo: null })).toBe('repoProblem');
  });
  it('leaves the other kinds as they are', () => {
    expect(pageKindOf({ kind: 'html', repo: null })).toBe('html');
    expect(pageKindOf({ kind: 'screenshot', repo: null })).toBe('screenshot');
  });
});

describe('repoProblemNote', () => {
  it('says a missing path at a resolved ref was moved or deleted, naming the commit', () => {
    expect(
      repoProblemNote(link({ problem: 'Nothing at path "docs/feature-map.md" at "main"' })),
    ).toBe(
      'The file was moved or deleted on main after this frame was made. The ref still resolves, to commit e40f9b2.',
    );
  });
  it('says only that the ref resolves for another problem with a SHA', () => {
    expect(repoProblemNote(link({ problem: 'File is too large' }))).toBe(
      'The ref still resolves, to commit e40f9b2.',
    );
  });
  it('says a deleted project has nothing to open, and says nothing for an unresolved ref', () => {
    expect(
      repoProblemNote(
        link({
          projectId: null,
          projectName: null,
          sha: null,
          problem: 'The project this frame pointed at was deleted',
        }),
      ),
    ).toBe('Nothing to open. The frame stays so its marks are kept.');
    expect(
      repoProblemNote(link({ sha: null, problem: 'No branch, tag or commit named "x"' })),
    ).toBeNull();
  });
});

describe('repoRenderOf', () => {
  it('picks the renderer from the path extension, whatever the case', () => {
    expect(repoRenderOf('docs/feature-map.md')).toBe('markdown');
    expect(repoRenderOf('docs/README.MARKDOWN')).toBe('markdown');
    expect(repoRenderOf('site/index.html')).toBe('html');
    expect(repoRenderOf('feature-map.json')).toBe('text');
    expect(repoRenderOf('Makefile')).toBe('text');
    expect(repoRenderOf('docs.md/notes')).toBe('text');
  });
});

describe('headStandingOf', () => {
  const head = '9f3c2a1'.padEnd(40, '0');
  it('is current when the proof head and the newest verdict head are the same commit, short or full', () => {
    expect(headStandingOf('9f3c2a1', head)).toBe('current');
    expect(headStandingOf(head, head)).toBe('current');
  });
  it('is older when the newest verdict is for another commit', () => {
    expect(headStandingOf('9f3c2a1', 'b71e0d4'.padEnd(40, '0'))).toBe('older');
  });
  it('is unknown without either head', () => {
    expect(headStandingOf(null, head)).toBe('unknown');
    expect(headStandingOf('9f3c2a1', null)).toBe('unknown');
  });
});

describe('formatClock', () => {
  it('writes minutes and zero-padded seconds', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(102.9)).toBe('1:42');
    expect(formatClock(3601)).toBe('60:01');
  });
});
