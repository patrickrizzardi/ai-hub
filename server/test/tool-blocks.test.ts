import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { hubTools } from '../../shared/validation/Claude';
import { launchBlocks } from '../modules/claude/platformPrompt';
import { hubToolsToMeasure } from '../modules/claude/tools';
import { boardBlock } from '../modules/claude/toolGroups/boardBlock';
import { gitBlock } from '../modules/claude/toolGroups/gitBlock';
import { OWNER_READS } from '../../shared/ownerText';

const hub = (...names: Array<string>): Array<string> => names.map((name) => `mcp__hub__${name}`);

// Text of the GitHub sections and of the local ones, by a phrase only that section has.
const GITHUB_TEXT = "It uses the owner's GitHub token";
const BASE_CHOICE_TEXT = 'A branch may have one open pull request per base branch';
const APPROVAL_TEXT = 'Either way the call returns at once';
const LOCAL_TEXT = "It works only on this session's own worktree";
const SHELL_TEXT = 'Use it rather than git in your shell';

describe('the text hub tools share, sent once per block and only for tools the run holds', () => {
  // Medium tier. Bug caught: the git text sent to an agent with no git or GitHub tool (context
  // spent on tools it cannot call), sent more than once, or a GitHub or approval paragraph sent to
  // an agent that holds only local git tools or only recon, which the paragraph is not true of.
  test.each([
    {
      held: ['Read', 'Bash', ...hub('read_task', 'recon')],
      present: [],
      absent: [GITHUB_TEXT, LOCAL_TEXT],
    },
    {
      held: hub('worktree_status'),
      present: [LOCAL_TEXT],
      absent: [GITHUB_TEXT, BASE_CHOICE_TEXT, APPROVAL_TEXT, SHELL_TEXT],
    },
    {
      held: hub('git_commit'),
      present: [LOCAL_TEXT, SHELL_TEXT],
      absent: [GITHUB_TEXT, BASE_CHOICE_TEXT, APPROVAL_TEXT],
    },
    {
      held: hub('pr_read'),
      present: [GITHUB_TEXT, BASE_CHOICE_TEXT],
      absent: [LOCAL_TEXT, SHELL_TEXT, APPROVAL_TEXT],
    },
    {
      held: hub('issue_create'),
      present: [GITHUB_TEXT, APPROVAL_TEXT],
      absent: [LOCAL_TEXT, BASE_CHOICE_TEXT],
    },
  ])('$held gets the sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'gitTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<git-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: a tool's own text and the shared block both carrying a moved
  // sentence (the same words paid for twice), or the owner-markdown paragraph left in a tool or
  // field description after the system prompt's writing block gave it to every agent.
  test('no tool or field description repeats text a block says', () => {
    const { tools } = hubToolsToMeasure([...hubTools], { toolTimeoutMs: 600_000, waitMs: 597_000 });
    const moved = [
      LOCAL_TEXT,
      SHELL_TEXT,
      GITHUB_TEXT,
      BASE_CHOICE_TEXT,
      APPROVAL_TEXT,
      'no tool takes a repository or address',
      'Text that came from GitHub or a commit',
      'Write for the owner, who reads it rendered as markdown',
      'Markdown the owner reads rendered (no underline',
    ];
    const texts = tools.flatMap(({ name, description, inputSchema }) => [
      [name, description] as const,
      [
        name,
        JSON.stringify(
          z.toJSONSchema(z.object(inputSchema as z.ZodRawShape), {
            target: 'draft-7',
            io: 'input',
          }),
        ),
      ] as const,
    ]);
    const repeats = texts.flatMap(([name, text]) =>
      moved.filter((sentence) => text.includes(sentence)).map((sentence) => `${name}: ${sentence}`),
    );
    expect(repeats).toEqual([]);
    // the owner-markdown pointer sits in the field that takes the text, not again in its tool's
    // description
    expect(tools.filter(({ description }) => description.includes(OWNER_READS))).toEqual([]);
  });

  // Medium tier. Bug caught: a section naming a tool that was renamed or never existed, so the
  // sentence it moved out of that tool's description reaches no agent and nothing fails.
  test('every tool a section names is a real hub tool', () => {
    const unmatched = [...gitBlock.sections, ...boardBlock.sections].flatMap(({ tools }) =>
      tools.filter(
        (pattern) =>
          !hubTools.some((name) =>
            pattern.endsWith('*')
              ? name.startsWith(`mcp__hub__${pattern.slice(0, -1)}`)
              : name === `mcp__hub__${pattern}`,
          ),
      ),
    );
    expect(unmatched).toEqual([]);
  });
});

// Text of the board sections, by a phrase only that section has.
const SIGHT_TEXT = 'You can see the cards assigned to you';
const ADMIN_EDITS_TEXT = 'A board admin edits any card';
const ADMIN_MOVES_TEXT = 'A board admin has no more power to move or accept';
const NOT_FOUND_TEXT = 'A card you cannot see answers "Card not found"';
const HELD_PLAN_TEXT = "A plan that awaits the owner's approval";
const STEPS_TEXT = 'A step is a piece of work to do';
const GATE_TEXT = 'below the dependency gate';
const VERIFIERS_TEXT = 'starts one verifier session per matching verifier';

describe('the board tools share their text once, sent only for the tools a run holds', () => {
  // Medium tier. Bug caught: the board text sent to an agent with no board tool, a section sent for
  // a tool it is not true of (the verifier paragraph to a run that can only read the board, the
  // steps paragraph to a run that only watches), or sent twice.
  test.each([
    { held: ['Read', ...hub('git_status')], present: [], absent: [SIGHT_TEXT] },
    {
      held: hub('read_board'),
      present: [SIGHT_TEXT, HELD_PLAN_TEXT],
      absent: [
        ADMIN_EDITS_TEXT,
        ADMIN_MOVES_TEXT,
        NOT_FOUND_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
        VERIFIERS_TEXT,
      ],
    },
    {
      held: hub('watch'),
      present: [SIGHT_TEXT, NOT_FOUND_TEXT],
      absent: [
        ADMIN_EDITS_TEXT,
        ADMIN_MOVES_TEXT,
        HELD_PLAN_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
        VERIFIERS_TEXT,
      ],
    },
    {
      held: hub('accept_task'),
      present: [SIGHT_TEXT, ADMIN_MOVES_TEXT, NOT_FOUND_TEXT, HELD_PLAN_TEXT, GATE_TEXT],
      absent: [ADMIN_EDITS_TEXT, STEPS_TEXT, VERIFIERS_TEXT],
    },
    {
      held: hub('update_task'),
      present: [SIGHT_TEXT, ADMIN_EDITS_TEXT, NOT_FOUND_TEXT, HELD_PLAN_TEXT, STEPS_TEXT],
      absent: [ADMIN_MOVES_TEXT, GATE_TEXT, VERIFIERS_TEXT],
    },
    {
      held: hub('create_task'),
      present: [SIGHT_TEXT, ADMIN_EDITS_TEXT, HELD_PLAN_TEXT],
      absent: [ADMIN_MOVES_TEXT, NOT_FOUND_TEXT, STEPS_TEXT, GATE_TEXT, VERIFIERS_TEXT],
    },
    {
      held: hub('read_task'),
      present: [SIGHT_TEXT, NOT_FOUND_TEXT],
      absent: [
        ADMIN_EDITS_TEXT,
        ADMIN_MOVES_TEXT,
        HELD_PLAN_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
        VERIFIERS_TEXT,
      ],
    },
    {
      held: hub('report_understanding'),
      present: [SIGHT_TEXT, NOT_FOUND_TEXT],
      absent: [
        ADMIN_EDITS_TEXT,
        ADMIN_MOVES_TEXT,
        HELD_PLAN_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
        VERIFIERS_TEXT,
      ],
    },
    {
      held: hub('submit_verdict'),
      present: [VERIFIERS_TEXT],
      absent: [
        SIGHT_TEXT,
        ADMIN_EDITS_TEXT,
        ADMIN_MOVES_TEXT,
        NOT_FOUND_TEXT,
        HELD_PLAN_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
      ],
    },
    {
      held: hub('move_task'),
      present: [
        SIGHT_TEXT,
        ADMIN_MOVES_TEXT,
        NOT_FOUND_TEXT,
        HELD_PLAN_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
        VERIFIERS_TEXT,
      ],
      absent: [ADMIN_EDITS_TEXT],
    },
  ])('$held gets the sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'boardTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<board-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: a board tool's own text and the shared block both carrying a moved
  // sentence (the same words paid for twice).
  test('no board tool or field description repeats text the block says', () => {
    const { tools } = hubToolsToMeasure([...hubTools], { toolTimeoutMs: 600_000, waitMs: 597_000 });
    const moved = [
      SIGHT_TEXT,
      ADMIN_EDITS_TEXT,
      ADMIN_MOVES_TEXT,
      NOT_FOUND_TEXT,
      HELD_PLAN_TEXT,
      STEPS_TEXT,
      GATE_TEXT,
      VERIFIERS_TEXT,
      'Card not found',
      'board admin',
      "awaits the owner's approval",
    ];
    const boardNames = new Set(
      boardBlock.sections
        .flatMap(({ tools: names }) => names)
        .filter((name) => !name.endsWith('*')),
    );
    const repeats = tools
      .filter(({ name }) => boardNames.has(name))
      .flatMap(({ name, description, inputSchema }) => {
        const schema = JSON.stringify(
          z.toJSONSchema(z.object(inputSchema as z.ZodRawShape), {
            target: 'draft-7',
            io: 'input',
          }),
        );
        return moved
          .filter((sentence) => description.includes(sentence) || schema.includes(sentence))
          .map((sentence) => `${name}: ${sentence}`);
      });
    expect(repeats).toEqual([]);
  });
});
