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
