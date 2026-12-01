import { describe, expect, test } from 'bun:test';
import {
  canonRuleFile,
  checkRuleFields,
  freeRulePath,
  parseRuleFile,
  readRuleFileCandidate,
  renderRuleFile,
  rewriteRuleFields,
} from './ruleFile';
import type { RuleFileFields } from './ruleFile';
import { format } from 'prettier';
import { HUB_PRETTIER_OPTIONS } from './repoFormat';
import type { RuleFormatter } from './repoFormat';

const hubFormat: RuleFormatter = async (text, path) =>
  format(text, { ...HUB_PRETTIER_OPTIONS, filepath: path });

/*
 * High tier (a parser and its inverse, on untrusted input; the sync's no-op guarantee rests on
 * canon being idempotent). Bugs caught: a file with no frontmatter that reads as changed (an
 * export pull request for every imported file); a value that does not survive render then parse
 * (a conflict forever); a trigger read wrong (a rule that reaches agents at the wrong time).
 */

const ALWAYS = { by: 'ALWAYS' } as const;

describe('parseRuleFile', () => {
  test('a file with no frontmatter takes its name from the stem and its description from the first heading', () => {
    const parsed = parseRuleFile(
      'Intro line\n\n## Running checks and tests\n\n- one\n',
      '.claude/rules/running-checks.md',
    );
    expect(parsed).toEqual({
      ok: true,
      fields: {
        name: 'running-checks',
        description: 'Running checks and tests',
        content: 'Intro line\n\n## Running checks and tests\n\n- one',
        trigger: ALWAYS,
      },
    });
  });

  test('without a heading the description is the first line with text, cut to 255 characters', () => {
    const parsed = parseRuleFile(`\n\n${'x'.repeat(300)}\nsecond`, '.claude/rules/a.md');
    expect(parsed.ok && parsed.fields.description).toBe('x'.repeat(255));
  });

  test('a heading inside a code fence is not the description', () => {
    const parsed = parseRuleFile('```\n# not this\n```\n# This\n', '.claude/rules/a.md');
    expect(parsed.ok && parsed.fields.description).toBe('This');
  });

  test.each([
    [
      'paths list',
      'paths:\n  - "src/**/*.ts"\n  - docs/*.md',
      { by: 'GLOB', globs: ['src/**/*.ts', 'docs/*.md'] },
    ],
    ['a single paths string', 'paths: src/**', { by: 'GLOB', globs: ['src/**'] }],
    ['trigger relevance', 'trigger: relevance', { by: 'RELEVANCE' }],
    ['trigger relevance in capitals', 'trigger: Relevance', { by: 'RELEVANCE' }],
    ['an empty paths list', 'paths: []', ALWAYS],
    ['another trigger value', 'trigger: always', ALWAYS],
    ['paths win over relevance', 'paths: a\ntrigger: relevance', { by: 'GLOB', globs: ['a'] }],
  ])('trigger from %s', (_name, frontmatter, trigger) => {
    const parsed = parseRuleFile(
      `---\nname: N\ndescription: D\n${frontmatter}\n---\n\nBody\n`,
      '.claude/rules/a.md',
    );
    expect(parsed.ok && parsed.fields.trigger).toEqual(trigger as RuleFileFields['trigger']);
  });

  test('unknown frontmatter fields are ignored and the body is what follows the frontmatter', () => {
    const parsed = parseRuleFile(
      '---\nname: N\ndescription: D\nowner: someone\n---\r\n\r\n\r\nBody\r\n',
      '.claude/rules/a.md',
    );
    expect(parsed).toEqual({
      ok: true,
      fields: { name: 'N', description: 'D', content: 'Body', trigger: ALWAYS },
    });
  });

  test.each([
    ['invalid YAML', '---\nname: [unclosed\n---\nBody'],
    ['a frontmatter that is not a mapping', '---\njust text\n---\nBody'],
    ['paths that is not text', '---\npaths:\n  - 1\n  - [a]\n---\nBody'],
    ['a name that is a list', '---\nname: [a, b]\n---\nBody'],
    ['a multi-line description', '---\ndescription: |\n  one\n  two\n---\nBody'],
    ['no content', '---\nname: N\ndescription: D\n---\n\n'],
    ['a name over 120 characters', `---\nname: ${'n'.repeat(121)}\n---\nBody`],
  ])('refuses %s', (_name, text) => {
    expect(parseRuleFile(text, '.claude/rules/a.md').ok).toBe(false);
  });

  test('an opening --- with no closing one is part of the text, not a frontmatter', () => {
    const parsed = parseRuleFile('---\nA rule that starts with a break\n', '.claude/rules/a.md');
    expect(parsed.ok && parsed.fields.content).toBe('---\nA rule that starts with a break');
  });
});

const fieldsTable: Array<[string, RuleFileFields]> = [
  [
    'always',
    { name: 'Plain', description: 'A plain rule', content: '# Title\n\n- a', trigger: ALWAYS },
  ],
  [
    'relevance',
    { name: 'R', description: 'Applies when x', content: 'Body', trigger: { by: 'RELEVANCE' } },
  ],
  [
    'glob',
    {
      name: 'G',
      description: 'D',
      content: 'Body',
      trigger: { by: 'GLOB', globs: ['src/**/*.ts', '*.md', '{a,b}/x'] },
    },
  ],
  [
    'awkward text',
    {
      name: 'a: b # c',
      description: '- "quoted" \'single\' : x',
      content: 'Body',
      trigger: ALWAYS,
    },
  ],
  ['yaml look-alikes', { name: 'true', description: 'null', content: 'Body', trigger: ALWAYS }],
  [
    'numbers and dates',
    { name: '123', description: '2026-11-17', content: 'Body', trigger: ALWAYS },
  ],
  [
    'unicode',
    {
      name: 'Régles — ünïcode ✓',
      description: 'Beschreibung: größer',
      content: 'Körper',
      trigger: ALWAYS,
    },
  ],
  [
    'content that starts with a break',
    { name: 'B', description: 'D', content: '---\nnot frontmatter\n---\ntext', trigger: ALWAYS },
  ],
  [
    'code fences in content',
    { name: 'F', description: 'D', content: '```md\n---\nx: y\n---\n```', trigger: ALWAYS },
  ],
];

describe('renderRuleFile', () => {
  test.each(fieldsTable)('%s survives render then parse unchanged', (_name, fields) => {
    expect(parseRuleFile(renderRuleFile(fields), '.claude/rules/x.md')).toEqual({
      ok: true,
      fields,
    });
  });

  test('writes the frontmatter in the documented order and ends with one newline', () => {
    const text = renderRuleFile({
      name: 'Name',
      description: 'D',
      content: 'Body',
      trigger: { by: 'GLOB', globs: ['a/**'] },
    });
    expect(text).toBe('---\nname: Name\ndescription: D\npaths:\n  - a/**\n---\n\nBody\n');
    expect(
      renderRuleFile({
        name: 'Name',
        description: 'D',
        content: 'Body',
        trigger: { by: 'RELEVANCE' },
      }),
    ).toBe('---\nname: Name\ndescription: D\ntrigger: relevance\n---\n\nBody\n');
  });
});

describe('canonRuleFile', () => {
  test('is idempotent, and a file with no frontmatter equals the file the hub would write for it', async () => {
    const raw = '## Hub tool descriptions\n\nText here.\n';
    const once = await canonRuleFile(raw, '.claude/rules/tool-descriptions.md', hubFormat);
    if (!once.ok) throw new Error(once.reason);
    const twice = await canonRuleFile(once.text, '.claude/rules/tool-descriptions.md', hubFormat);
    expect(twice).toEqual(once);
    expect(once.text).toBe(
      '---\nname: tool-descriptions\ndescription: Hub tool descriptions\n---\n\n## Hub tool descriptions\n\nText here.\n',
    );
  });
});

describe('freeRulePath', () => {
  test('slugs the name to lowercase letters, digits and dashes', () => {
    expect(freeRulePath('  Hub: Tool_Descriptions!! ', new Set())).toBe(
      '.claude/rules/hub-tool-descriptions.md',
    );
    expect(freeRulePath('!!!', new Set())).toBe('.claude/rules/rule.md');
  });

  test('numbers a clash, ignoring case', () => {
    const taken = new Set(['.claude/rules/a.md', '.claude/rules/A-2.md']);
    expect(freeRulePath('a', taken)).toBe('.claude/rules/a-3.md');
  });
});

const LONG = 'x'.repeat(300);

describe('readRuleFileCandidate and checkRuleFields', () => {
  // Bug caught: an over-long description cut to fit instead of refused (the owner must fix it), or
  // the file's own value lost so the card could not show it.
  test('keeps a description over the limit as written and the library refuses it by field', () => {
    const read = readRuleFileCandidate(
      `---\nname: big\ndescription: ${LONG}\n---\n\nBody\n`,
      '.claude/rules/big.md',
    );
    if (!read.ok) throw new Error('expected a candidate');
    expect(read.candidate.description).toBe(LONG);
    expect(read.candidate.hasFrontmatter).toBe(true);
    const checked = checkRuleFields(read.candidate);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.issues.map((issue) => issue.field)).toEqual(['description']);
  });

  test('a file with no frontmatter says so and takes its name from the stem', () => {
    const read = readRuleFileCandidate('## Branching\n', '.claude/rules/branching.md');
    if (!read.ok) throw new Error('expected a candidate');
    expect(read.candidate).toMatchObject({ hasFrontmatter: false, name: 'branching' });
  });

  test('a frontmatter that is not YAML is a refusal', () => {
    expect(readRuleFileCandidate('---\nname: [\n---\nBody', '.claude/rules/a.md').ok).toBe(false);
  });
});

describe('rewriteRuleFields', () => {
  // Bug caught: a rename that touches more than `name:` (the body, the other fields) so the pull
  // request shows changes nobody asked for, or a rewrite the parser reads differently.
  test('a rename changes only the name line and keeps the body and the other fields', () => {
    const text =
      '---\nname: deploy\ndescription: Steps to deploy\npaths:\n  - deploy/**\n---\n\n## Deploy\n\n- keep   this  spacing\n';
    const rewritten = rewriteRuleFields(text, { name: 'deploy-staging' });
    if (!rewritten.ok) throw new Error('expected a rewrite');
    expect(rewritten.text).toBe(text.replace('name: deploy\n', 'name: deploy-staging\n'));
    expect(parseRuleFile(rewritten.text, '.claude/rules/deploy.md')).toMatchObject({
      ok: true,
      fields: { name: 'deploy-staging', trigger: { by: 'GLOB', globs: ['deploy/**'] } },
    });
  });

  test('a description is replaced in place and a long one becomes valid', () => {
    const text = `---\nname: big\ndescription: ${LONG}\n---\n\nBody\n`;
    const rewritten = rewriteRuleFields(text, { description: 'Short and clear' });
    if (!rewritten.ok) throw new Error('expected a rewrite');
    expect(rewritten.text).toBe('---\nname: big\ndescription: Short and clear\n---\n\nBody\n');
  });

  test('a file with no frontmatter gets one with the new name and keeps its text', () => {
    const text = '## Branching\n\nText\n';
    const rewritten = rewriteRuleFields(text, { name: 'branching-yinz' });
    if (!rewritten.ok) throw new Error('expected a rewrite');
    expect(rewritten.text).toBe('---\nname: branching-yinz\n---\n\n## Branching\n\nText\n');
    expect(parseRuleFile(rewritten.text, '.claude/rules/branching.md')).toMatchObject({
      ok: true,
      fields: { name: 'branching-yinz', description: 'Branching' },
    });
  });

  test('a value that needs quoting survives the round trip', () => {
    const description = 'Applies when: writing "quoted" things, #tags and a: b';
    const rewritten = rewriteRuleFields('Body\n', { name: 'q', description });
    if (!rewritten.ok) throw new Error('expected a rewrite');
    expect(parseRuleFile(rewritten.text, '.claude/rules/q.md')).toMatchObject({
      ok: true,
      fields: { name: 'q', description },
    });
  });

  test('a frontmatter that is not YAML is refused, never overwritten', () => {
    expect(rewriteRuleFields('---\nname: [\n---\nBody', { name: 'x' }).ok).toBe(false);
  });
});
