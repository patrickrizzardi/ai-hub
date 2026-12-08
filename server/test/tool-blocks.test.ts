import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { hubTools } from '../../shared/validation/Claude';
import { launchBlocks } from '../modules/claude/platformPrompt';
import { hubToolsToMeasure } from '../modules/claude/tools';
import { gitBlock } from '../modules/claude/toolGroups/gitBlock';
import { noteBlock } from '../modules/claude/toolGroups/noteBlock';
import { OWNER_READS } from '../../shared/ownerText';

const hub = (...names: Array<string>): Array<string> => names.map((name) => `mcp__hub__${name}`);

// Text of the GitHub sections and of the local ones, by a phrase only that section has.
const GITHUB_TEXT = "It uses the owner's GitHub token";
const BASE_CHOICE_TEXT = 'A branch may have one open pull request per base branch';
const APPROVAL_TEXT = 'Either way the call returns at once';
const LOCAL_TEXT = "It works only on this session's own worktree";
const SHELL_TEXT = 'Use it rather than git in your shell';

// Text of each note section, by a phrase only that section has.
const MODEL_TEXT = 'A note belongs to the agent that wrote it';
const VISIBLE_TEXT = 'It works only on notes you can see';
const NO_SUCH_TEXT = 'A note outside that is refused in the same words';
const OWN_ONLY_TEXT = 'A note you did not write is refused';
const CLEANUP_TEXT = 'It is refused in a notes cleanup session';
const WRITING_TEXT = 'Where a note goes is set by these answers';
const COUNTED_TEXT = "Counting a note's tokens";
const CONFIRMS_TEXT = 'counts as confirming';
const SHOWN_TEXT = "It shows each note's id";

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

  // Medium tier. Bug caught: the note text sent to an agent with no note tool, or a section that is
  // not true of the tools the run holds sent with them (the write limits to a reader, the
  // cleanup-session refusal to read_note, the ownership refusal to a creator).
  test.each([
    {
      held: ['Read', ...hub('git_status')],
      present: [],
      absent: [MODEL_TEXT],
    },
    {
      held: hub('read_note'),
      present: [MODEL_TEXT, VISIBLE_TEXT, NO_SUCH_TEXT, CONFIRMS_TEXT, SHOWN_TEXT],
      absent: [OWN_ONLY_TEXT, CLEANUP_TEXT, WRITING_TEXT, COUNTED_TEXT],
    },
    {
      held: hub('list_notes'),
      present: [MODEL_TEXT, VISIBLE_TEXT, SHOWN_TEXT],
      absent: [NO_SUCH_TEXT, OWN_ONLY_TEXT, CONFIRMS_TEXT],
    },
    {
      held: hub('read_archived_notes'),
      present: [MODEL_TEXT, SHOWN_TEXT],
      absent: [VISIBLE_TEXT, CONFIRMS_TEXT, WRITING_TEXT],
    },
    {
      held: hub('create_note'),
      present: [MODEL_TEXT, CLEANUP_TEXT, WRITING_TEXT, COUNTED_TEXT],
      absent: [VISIBLE_TEXT, OWN_ONLY_TEXT, CONFIRMS_TEXT, SHOWN_TEXT],
    },
    {
      held: hub('delete_note'),
      present: [MODEL_TEXT, VISIBLE_TEXT, OWN_ONLY_TEXT, CLEANUP_TEXT],
      absent: [WRITING_TEXT, COUNTED_TEXT, CONFIRMS_TEXT],
    },
    {
      held: hub('propose_notes_cleanup'),
      present: [MODEL_TEXT, VISIBLE_TEXT, WRITING_TEXT],
      absent: [OWN_ONLY_TEXT, CLEANUP_TEXT, COUNTED_TEXT, SHOWN_TEXT],
    },
  ])('$held gets the note sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'noteTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<note-tools>\n')).toBe(true);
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
      MODEL_TEXT,
      VISIBLE_TEXT,
      NO_SUCH_TEXT,
      OWN_ONLY_TEXT,
      CLEANUP_TEXT,
      WRITING_TEXT,
      COUNTED_TEXT,
      SHOWN_TEXT,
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
    const unmatched = [...gitBlock.sections, ...noteBlock.sections].flatMap(({ tools }) =>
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
