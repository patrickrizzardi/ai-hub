import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The door verdict merges nothing (card #1725's exit line 4): its module and its endpoints hold no
 * call that could merge, write to GitHub, or reach a merge path. High tier: a verdict that could
 * merge turns "would auto-merge" from a dry run into the live thing Chief kept out of this plan.
 */

const MODULE = import.meta.dir;
const ENDPOINTS = join(MODULE, '../../transport/http/doorVerdicts.ts');

const sources = (): Array<{ name: string; text: string }> => [
  ...readdirSync(MODULE)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => ({ name, text: readFileSync(join(MODULE, name), 'utf8') })),
  { name: 'doorVerdicts.ts (endpoints)', text: readFileSync(ENDPOINTS, 'utf8') },
];

const FORBIDDEN: Array<[string, RegExp]> = [
  ['a merge call', /\bmerge\w*\s*\(/u],
  ['a merge path', /\/merge\b|pr_merge|pullToMerge|gitMerge|mergeMethods/u],
  ['a GitHub write method', /['"`](POST|PUT|PATCH|DELETE)['"`]/u],
  ['a write route', /\bapi\.(post|put|patch|delete)\(/u],
  [
    'the gated git actions',
    /worktrees\/(gated|gatedWorkflow|ownerPublish|ownerCreate|pullToMerge)/u,
  ],
];

describe('the door verdict code', () => {
  test.each(FORBIDDEN)('holds no %s', (_name, pattern) => {
    for (const { name, text } of sources()) {
      expect({ name, found: pattern.exec(text)?.[0] ?? null }).toEqual({ name, found: null });
    }
  });
});

/*
 * The one write the verdict code is allowed, the hub's proof comment (card #2002): proofComment/
 * holds the only POST and PATCH, to a pull request's comments and to one comment by id, and no
 * merge, DELETE or PUT anywhere. High tier: a second write path is how "keeps a comment current"
 * becomes a way to change a pull request, its branch or its merge.
 */

const COMMENT_MODULE = join(MODULE, '../proofComment');
const WRITER = 'githubComments.ts';

const commentSources = (): Array<{ name: string; text: string }> =>
  readdirSync(COMMENT_MODULE)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => ({ name, text: readFileSync(join(COMMENT_MODULE, name), 'utf8') }));

const COMMENT_FORBIDDEN = FORBIDDEN.filter(([name]) => name !== 'a GitHub write method');
const WRITE_METHOD = /['"`](POST|PUT|PATCH|DELETE)['"`][^;]*?`([^`]*)`/u;

describe('the proof comment code', () => {
  test.each(COMMENT_FORBIDDEN)('holds no %s', (_name, pattern) => {
    for (const { name, text } of commentSources()) {
      expect({ name, found: pattern.exec(text)?.[0] ?? null }).toEqual({ name, found: null });
    }
  });

  test('writes to GitHub only from its one writer, and only a new comment or an edit of one', () => {
    const writes = commentSources().flatMap(({ name, text }) =>
      [...text.matchAll(new RegExp(WRITE_METHOD, 'gu'))].map((found) => ({
        name,
        method: found[1],
        path: found[2],
      })),
    );
    expect(writes).toEqual([
      { name: WRITER, method: 'POST', path: '/repos/${slug}/issues/${prNumber}/comments' },
      { name: WRITER, method: 'PATCH', path: '/repos/${slug}/issues/comments/${commentId}' },
    ]);
  });
});
