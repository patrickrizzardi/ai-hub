import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { hubTools } from '../../shared/validation/Claude';
import { launchBlocks } from '../modules/claude/platformPrompt';
import { hubToolsToMeasure } from '../modules/claude/tools';
import { artifactBlock } from '../modules/claude/toolGroups/artifactBlock';
import { fileBlock } from '../modules/claude/toolGroups/fileBlock';
import { gitBlock } from '../modules/claude/toolGroups/gitBlock';
import { OWNER_READS } from '../../shared/ownerText';

const hub = (...names: Array<string>): Array<string> => names.map((name) => `mcp__hub__${name}`);

// Text of the GitHub sections and of the local ones, by a phrase only that section has.
const GITHUB_TEXT = "It uses the owner's GitHub token";
const BASE_CHOICE_TEXT = 'A branch may have one open pull request per base branch';
const APPROVAL_TEXT = 'Either way the call returns at once';
const LOCAL_TEXT = "It works only on this session's own worktree";
const SHELL_TEXT = 'Use it rather than git in your shell';
// Text of the artifact and file sections, by a phrase only that section has.
const ARTIFACT_KEPT_TEXT = 'never in a project folder';
const FRAME_TEXT = 'sandboxed frame';
const ARTIFACT_GIVEN_TEXT = 'No such artifact';
const SHARE_SOURCE_TEXT = 'tool-results';
const CAPTION_TEXT = 'It takes no caption';
const FORWARD_ROUTE_TEXT = 'It sends only up the chain';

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
      FRAME_TEXT,
      ARTIFACT_GIVEN_TEXT,
      ARTIFACT_KEPT_TEXT,
      SHARE_SOURCE_TEXT,
      CAPTION_TEXT,
      FORWARD_ROUTE_TEXT,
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
    const unmatched = [gitBlock, artifactBlock, fileBlock]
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

describe('the artifact and file blocks, keyed to the tools each sentence is true of', () => {
  // Medium tier. Bug caught: the artifact text sent to an agent with no artifact tool, the frame
  // paragraph (create and update only) sent for a read-only run, or the "given by id or link"
  // paragraph (update and read only) sent for create, which takes no artifact.
  test.each([
    {
      held: ['Read', ...hub('read_task', 'git_status')],
      block: 'artifactTools',
      present: [],
      absent: [ARTIFACT_KEPT_TEXT, FRAME_TEXT, ARTIFACT_GIVEN_TEXT],
    },
    {
      held: hub('artifact_create'),
      block: 'artifactTools',
      present: [ARTIFACT_KEPT_TEXT, FRAME_TEXT],
      absent: [ARTIFACT_GIVEN_TEXT],
    },
    {
      held: hub('artifact_update'),
      block: 'artifactTools',
      present: [ARTIFACT_KEPT_TEXT, FRAME_TEXT, ARTIFACT_GIVEN_TEXT],
      absent: [],
    },
    {
      held: hub('artifact_read'),
      block: 'artifactTools',
      present: [ARTIFACT_KEPT_TEXT, ARTIFACT_GIVEN_TEXT],
      absent: [FRAME_TEXT],
    },
  ])('$held gets the $block sections it holds a tool of', ({ held, block, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === block,
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<artifact-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: the file text sent to an agent with no file tool, the where-to-save
  // paragraph (share tools only) sent for a forward-only run, or the forwarding route (forward
  // tools only) sent for a share-only run.
  test.each([
    {
      held: ['Read', ...hub('read_task')],
      present: [],
      absent: [SHARE_SOURCE_TEXT, CAPTION_TEXT, FORWARD_ROUTE_TEXT],
    },
    {
      held: hub('share_image'),
      present: [CAPTION_TEXT, SHARE_SOURCE_TEXT],
      absent: [FORWARD_ROUTE_TEXT],
    },
    {
      held: hub('share_file'),
      present: [CAPTION_TEXT, SHARE_SOURCE_TEXT],
      absent: [FORWARD_ROUTE_TEXT],
    },
    {
      held: hub('forward_file'),
      present: [CAPTION_TEXT, FORWARD_ROUTE_TEXT],
      absent: [SHARE_SOURCE_TEXT],
    },
    {
      held: hub('forward_image'),
      present: [CAPTION_TEXT, FORWARD_ROUTE_TEXT],
      absent: [SHARE_SOURCE_TEXT],
    },
  ])('$held gets the fileTools sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'fileTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<file-tools>\n')).toBe(true);
  });
});
