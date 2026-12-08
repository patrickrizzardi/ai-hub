import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { hubTools } from '../../shared/validation/Claude';
import { launchBlocks } from '../modules/claude/platformPrompt';
import { hubToolsToMeasure } from '../modules/claude/tools';
import { gitBlock } from '../modules/claude/toolGroups/gitBlock';
import { planningBlock } from '../modules/claude/toolGroups/planningBlock';
import { OWNER_READS } from '../../shared/ownerText';

const hub = (...names: Array<string>): Array<string> => names.map((name) => `mcp__hub__${name}`);

// Text of the GitHub sections and of the local ones, by a phrase only that section has.
const GITHUB_TEXT = "It uses the owner's GitHub token";
const BASE_CHOICE_TEXT = 'A branch may have one open pull request per base branch';
const APPROVAL_TEXT = 'Either way the call returns at once';
const LOCAL_TEXT = "It works only on this session's own worktree";
const SHELL_TEXT = 'Use it rather than git in your shell';

// Text of the planning sections, by a phrase only that section has.
const OWN_SESSION_TEXT = 'names one of your own sessions';
const CLOSED_SESSION_TEXT = 'It is refused once the session is committed or abandoned';
const WAITING_TEXT = 'It is refused while the session waits on the owner';
const ASKING_TEXT = 'goes to the chat of your own session first';
const PLAN_LEADER_TEXT = "Only the plan's leader";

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

  // Medium tier. Bug caught: the planning text sent to an agent with no planning tool, or a
  // paragraph sent to a tool it is not true of (plan_abandon, which ends a wait that the others are
  // refused on; plan_start, which takes no session; edit_plan, which has no session at all).
  test.each([
    {
      held: hub('read_task', 'move_task'),
      present: [],
      absent: [OWN_SESSION_TEXT, PLAN_LEADER_TEXT],
    },
    {
      held: hub('plan_start'),
      present: [],
      absent: [OWN_SESSION_TEXT, CLOSED_SESSION_TEXT, WAITING_TEXT, ASKING_TEXT, PLAN_LEADER_TEXT],
    },
    {
      held: hub('plan_abandon'),
      present: [OWN_SESSION_TEXT, CLOSED_SESSION_TEXT],
      absent: [WAITING_TEXT, ASKING_TEXT, PLAN_LEADER_TEXT],
    },
    {
      held: hub('plan_status'),
      present: [OWN_SESSION_TEXT, ASKING_TEXT],
      absent: [CLOSED_SESSION_TEXT, WAITING_TEXT, PLAN_LEADER_TEXT],
    },
    {
      held: hub('plan_defer'),
      present: [OWN_SESSION_TEXT, CLOSED_SESSION_TEXT, WAITING_TEXT],
      absent: [ASKING_TEXT, PLAN_LEADER_TEXT],
    },
    {
      held: hub('edit_plan'),
      present: [PLAN_LEADER_TEXT],
      absent: [OWN_SESSION_TEXT, CLOSED_SESSION_TEXT, WAITING_TEXT, ASKING_TEXT],
    },
  ])('$held gets the planning sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'planningTools',
    );
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    // plan_start alone still gets the reply sentence, so the block exists whenever a section does
    expect(blocks).toHaveLength(held.length === 2 ? 0 : 1);
    expect(text === '' || text.startsWith('<planning-tools>\n')).toBe(true);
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
      OWN_SESSION_TEXT,
      'no planning session made has no leader',
      ASKING_TEXT,
      'Plan session <id> not found',
      'Plan <id> not found',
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
    const unmatched = [gitBlock, planningBlock]
      .flatMap(({ sections }) => sections)
      .flatMap(({ tools }) =>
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
