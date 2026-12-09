import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { hubTools } from '../../shared/validation/Claude';
import { launchBlocks } from '../modules/claude/platformPrompt';
import { hubToolsToMeasure } from '../modules/claude/tools';
import { lessonBlock } from '../modules/claude/toolGroups/lessonBlock';

const hub = (...names: Array<string>): Array<string> => names.map((name) => `mcp__hub__${name}`);

const LIFECYCLE_TEXT = 'A lesson is stored as pending';
const LEADER_TEXT = 'The hub sends the plan';
const WHERE_TEXT = "A change to the hub's own code is a suggest_hub_change";

describe('the text the lesson, review and suggestion tools share', () => {
  // Medium tier. Bug caught: a shared paragraph sent to an agent whose tools it is not true of
  // (the lesson lifecycle to a read_rule holder), sent to an agent holding none of its tools, or
  // sent under the wrong tag.
  test.each([
    { held: ['Read', ...hub('read_task')], present: [], absent: [LIFECYCLE_TEXT] },
    {
      held: hub('read_rule', 'read_tools'),
      present: [],
      absent: [LIFECYCLE_TEXT, LEADER_TEXT, WHERE_TEXT],
    },
    {
      held: hub('mark_lesson_applied'),
      present: [LIFECYCLE_TEXT],
      absent: [LEADER_TEXT, WHERE_TEXT],
    },
    {
      held: hub('record_lesson'),
      present: [LIFECYCLE_TEXT, WHERE_TEXT],
      absent: [LEADER_TEXT],
    },
    {
      held: hub('read_aar_pack'),
      present: [LEADER_TEXT],
      absent: [LIFECYCLE_TEXT, WHERE_TEXT],
    },
    {
      held: hub('submit_aar'),
      present: [LEADER_TEXT, WHERE_TEXT],
      absent: [LIFECYCLE_TEXT],
    },
    {
      held: hub('suggest_hub_change'),
      present: [WHERE_TEXT],
      absent: [LIFECYCLE_TEXT, LEADER_TEXT],
    },
  ])('$held gets the sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'lessonTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<lesson-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: a sentence moved into the block and also left in a tool's description
  // or a field text, so the same words are paid for twice.
  test('no tool or field text repeats a sentence of the block', () => {
    const { tools } = hubToolsToMeasure([...hubTools], { toolTimeoutMs: 600_000, waitMs: 597_000 });
    const sentences = lessonBlock.sections.flatMap(({ text }) =>
      text.split(/(?<=\.) /).filter((sentence) => sentence.length > 40),
    );
    const repeats = tools.flatMap(({ name, description, inputSchema }) => {
      const schema = JSON.stringify(
        z.toJSONSchema(z.object(inputSchema as z.ZodRawShape), { target: 'draft-7', io: 'input' }),
      );
      return sentences
        .filter((sentence) => description.includes(sentence) || schema.includes(sentence))
        .map((sentence) => `${name}: ${sentence}`);
    });
    expect(repeats).toEqual([]);
  });

  // Medium tier. Bug caught: a section naming a tool that was renamed or never existed, so the
  // sentence moved out of that tool's description reaches no agent and nothing fails.
  test('every tool a section names is a real hub tool', () => {
    const unmatched = lessonBlock.sections.flatMap(({ tools }) =>
      tools.filter((name) => !hubTools.some((hubName) => hubName === `mcp__hub__${name}`)),
    );
    expect(unmatched).toEqual([]);
  });
});
