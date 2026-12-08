import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { hubTools } from '../../shared/validation/Claude';
import { launchBlocks } from '../modules/claude/platformPrompt';
import { hubToolsToMeasure } from '../modules/claude/tools';
import { gitBlock } from '../modules/claude/toolGroups/gitBlock';
import { libraryBlock } from '../modules/claude/toolGroups/libraryBlock';
import { OWNER_READS } from '../../shared/ownerText';

const hub = (...names: Array<string>): Array<string> => names.map((name) => `mcp__hub__${name}`);

// Text of the GitHub sections and of the local ones, by a phrase only that section has.
const GITHUB_TEXT = "It uses the owner's GitHub token";
const BASE_CHOICE_TEXT = 'A branch may have one open pull request per base branch';
const APPROVAL_TEXT = 'Either way the call returns at once';
const LOCAL_TEXT = "It works only on this session's own worktree";
const SHELL_TEXT = 'Use it rather than git in your shell';

// The library sections, by a phrase only that section has.
const FILING_TEXT = 'It files a request for the owner and changes nothing now';
const WAITING_TEXT = 'When the item already has a change waiting';
const CLASH_TEXT = 'A merge clashes when the same field';
const FIELDS_TEXT = 'A field left out keeps the item';
const NEW_ITEM_TEXT = 'A new item is matched by its name';
const ROLES_TEXT = 'An agent gets every rule and runbook that shares a role';
const DECISION_TEXT = 'the decision reaches you as a hub message';
const RULES_TEXT = 'A global rule or runbook with no role';
const DELETE_TEXT = 'An approved delete is permanent';
const CHANGES_TEXT = 'It covers only the requests the write and delete tools file';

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

  // Medium tier. Bug caught: the library text sent to an agent with no library tool, sent more than
  // once, or a paragraph sent to a tool it is not true of (the clash and onPending text to
  // write_org, which has no onPending; the delete text to a write tool; the project-item text to a
  // tool that sets no project).
  test.each([
    { held: ['Read', ...hub('read_task', 'recon')], present: [], absent: [FILING_TEXT] },
    {
      held: hub('write_org'),
      present: [FILING_TEXT, DECISION_TEXT, WAITING_TEXT],
      absent: [
        CLASH_TEXT,
        FIELDS_TEXT,
        NEW_ITEM_TEXT,
        ROLES_TEXT,
        RULES_TEXT,
        DELETE_TEXT,
        CHANGES_TEXT,
      ],
    },
    {
      held: hub('write_project'),
      present: [FILING_TEXT, WAITING_TEXT, CLASH_TEXT],
      absent: [FIELDS_TEXT, NEW_ITEM_TEXT, ROLES_TEXT, RULES_TEXT, DELETE_TEXT, CHANGES_TEXT],
    },
    {
      held: hub('write_role'),
      present: [FILING_TEXT, WAITING_TEXT, CLASH_TEXT, NEW_ITEM_TEXT, ROLES_TEXT],
      absent: [FIELDS_TEXT, RULES_TEXT, DELETE_TEXT, CHANGES_TEXT],
    },
    {
      held: hub('write_rule'),
      present: [
        FILING_TEXT,
        WAITING_TEXT,
        CLASH_TEXT,
        FIELDS_TEXT,
        NEW_ITEM_TEXT,
        ROLES_TEXT,
        RULES_TEXT,
      ],
      absent: [DELETE_TEXT, CHANGES_TEXT],
    },
    {
      held: hub('delete_role'),
      present: [FILING_TEXT, DECISION_TEXT, DELETE_TEXT],
      absent: [
        WAITING_TEXT,
        CLASH_TEXT,
        FIELDS_TEXT,
        NEW_ITEM_TEXT,
        ROLES_TEXT,
        RULES_TEXT,
        CHANGES_TEXT,
      ],
    },
    {
      held: hub('list_library_changes'),
      present: [CHANGES_TEXT],
      absent: [FILING_TEXT, WAITING_TEXT, DELETE_TEXT],
    },
  ])('$held gets the library sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'libraryTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<library-tools>\n')).toBe(true);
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
      FILING_TEXT,
      DECISION_TEXT,
      WAITING_TEXT,
      CLASH_TEXT,
      FIELDS_TEXT,
      NEW_ITEM_TEXT,
      ROLES_TEXT,
      RULES_TEXT,
      DELETE_TEXT,
      CHANGES_TEXT,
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
    const unmatched = [...gitBlock.sections, ...libraryBlock.sections].flatMap(({ tools }) =>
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
