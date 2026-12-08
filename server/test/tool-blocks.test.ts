import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { hubTools } from '../../shared/validation/Claude';
import { launchBlocks } from '../modules/claude/platformPrompt';
import { hubToolsToMeasure } from '../modules/claude/tools';
import { agentControlBlock } from '../modules/claude/toolGroups/agentControlBlock';
import { gitBlock } from '../modules/claude/toolGroups/gitBlock';
import { OWNER_READS } from '../../shared/ownerText';

const hub = (...names: Array<string>): Array<string> => names.map((name) => `mcp__hub__${name}`);

// Text of the GitHub sections and of the local ones, by a phrase only that section has.
const GITHUB_TEXT = "It uses the owner's GitHub token";
const BASE_CHOICE_TEXT = 'A branch may have one open pull request per base branch';
const APPROVAL_TEXT = 'Either way the call returns at once';
const LOCAL_TEXT = "It works only on this session's own worktree";
const SHELL_TEXT = 'Use it rather than git in your shell';

const BELOW_SIGHT_TEXT = 'It may be given the sessionId of any agent below the ones you dispatched';
const REPORT_SHAPE_TEXT = "Its answer gives the agent's report";
const REACH_TEXT = 'It acts on an agent you dispatched or consulted while your org line';
const ENDED_RUNS_TEXT = 'A run it ends does not report to the agent above it';
const HELD_AGENT_TEXT = 'A held agent takes no new message';
const HELD_BELOW_TEXT = 'Its answer lists the agent and each agent below it that this call held';
const HOLD_ENDS_WAIT_TEXT =
  'ends any wait_for_agents or wait_for_checks that held agent is in at once';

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

  // Medium tier. Bug caught: the agent-control text sent to an agent that holds none of those
  // tools, or a paragraph sent to a tool it is not true of (the hold paragraphs to kill_agent, the
  // report shape to a hold tool, the below-tree sight to a tool that may not look below).
  test.each([
    {
      held: ['Read', ...hub('read_task', 'dispatch_agent')],
      present: [],
      absent: [BELOW_SIGHT_TEXT, REACH_TEXT, HELD_AGENT_TEXT],
    },
    {
      held: hub('agent_status'),
      present: [BELOW_SIGHT_TEXT],
      absent: [REPORT_SHAPE_TEXT, REACH_TEXT, HELD_AGENT_TEXT, HOLD_ENDS_WAIT_TEXT],
    },
    {
      held: hub('wait_for_agents'),
      present: [BELOW_SIGHT_TEXT, REPORT_SHAPE_TEXT, HOLD_ENDS_WAIT_TEXT],
      absent: [REACH_TEXT, ENDED_RUNS_TEXT, HELD_AGENT_TEXT, HELD_BELOW_TEXT],
    },
    {
      held: hub('kill_agent'),
      present: [REACH_TEXT, REPORT_SHAPE_TEXT, ENDED_RUNS_TEXT],
      absent: [BELOW_SIGHT_TEXT, HELD_AGENT_TEXT, HELD_BELOW_TEXT, HOLD_ENDS_WAIT_TEXT],
    },
    {
      held: hub('stop_agent'),
      present: [REACH_TEXT, ENDED_RUNS_TEXT, HELD_AGENT_TEXT, HELD_BELOW_TEXT, HOLD_ENDS_WAIT_TEXT],
      absent: [BELOW_SIGHT_TEXT, REPORT_SHAPE_TEXT],
    },
    {
      held: hub('pause_agent'),
      present: [REACH_TEXT, HELD_AGENT_TEXT, HELD_BELOW_TEXT, HOLD_ENDS_WAIT_TEXT],
      absent: [ENDED_RUNS_TEXT, REPORT_SHAPE_TEXT, BELOW_SIGHT_TEXT],
    },
    {
      held: hub('resume_agent'),
      present: [REACH_TEXT, HELD_AGENT_TEXT],
      absent: [HELD_BELOW_TEXT, ENDED_RUNS_TEXT, REPORT_SHAPE_TEXT, HOLD_ENDS_WAIT_TEXT],
    },
  ])('$held gets the agent-control sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'agentControl',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<agent-control>\n')).toBe(true);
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
      BELOW_SIGHT_TEXT,
      REPORT_SHAPE_TEXT,
      REACH_TEXT,
      ENDED_RUNS_TEXT,
      HELD_AGENT_TEXT,
      HELD_BELOW_TEXT,
      HOLD_ENDS_WAIT_TEXT,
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
    const unmatched = [...gitBlock.sections, ...agentControlBlock.sections].flatMap(({ tools }) =>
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
