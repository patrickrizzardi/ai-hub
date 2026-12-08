/*
 * Text that several hub tools share, said once in the system prompt instead of once per tool.
 *
 * A block is one tagged part of the prompt (platformPrompt.ts launchBlocks) made of sections. A
 * section names the tools it is about, with their text after it; the same list keys it: a section
 * is sent only when the run holds at least one tool it names, and a block only when one of its
 * sections is. A list may name tools of any picker category, so a paragraph shared across groups
 * is one section, sent once whichever of its tools the run holds.
 *
 * The text of each tool group is its own module (gitBlock.ts, sshBlock.ts, agentsBlock.ts, libraryBlock.ts,
 * noteBlock.ts, artifactBlock.ts, fileBlock.ts, boardBlock.ts, planningBlock.ts, libraryReadBlock.ts, agentControlBlock.ts); a new
 * group is a module and a line in TOOL_BLOCKS below.
 */
import { agentsBlock } from './agentsBlock';
import { artifactBlock } from './artifactBlock';
import { fileBlock } from './fileBlock';
import { boardBlock } from './boardBlock';
import { agentControlBlock } from './agentControlBlock';
import { gitBlock } from './gitBlock';
import { sshBlock } from './sshBlock';
import { libraryBlock } from './libraryBlock';
import { noteBlock } from './noteBlock';
import { planningBlock } from './planningBlock';
import { libraryReadBlock } from './libraryReadBlock';

// The CLI's prefix on every hub tool's name; a section names tools without it.
export const HUB_TOOL_PREFIX = 'mcp__hub__';

export interface ToolSection {
  // tool names without the CLI prefix; one ending in * names every tool with that start (`pr_*`)
  tools: ReadonlyArray<string>;
  // what the section says of each tool it names
  text: string;
}

export interface ToolBlock {
  id: ToolBlockId;
  // bump whenever the block's text changes, so a stored prompt names the exact text
  version: number;
  sections: ReadonlyArray<ToolSection>;
}

// The ids of the blocks below; platformPrompt.ts gives each its tag.
export type ToolBlockId =
  | 'gitTools'
  | 'sshTools'
  | 'agentTools'
  | 'libraryTools'
  | 'noteTools'
  | 'artifactTools'
  | 'fileTools'
  | 'boardTools'
  | 'planningTools'
  | 'libraryReadTools'
  | 'agentControl';

const TOOL_BLOCKS: ReadonlyArray<ToolBlock> = [
  gitBlock,
  sshBlock,
  agentsBlock,
  libraryBlock,
  noteBlock,
  artifactBlock,
  fileBlock,
  boardBlock,
  planningBlock,
  libraryReadBlock,
  agentControlBlock,
];

const matches = (pattern: string, name: string): boolean =>
  pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

const holdsOneOf = (section: ToolSection, hubNames: ReadonlyArray<string>): boolean =>
  section.tools.some((pattern) => hubNames.some((name) => matches(pattern, name)));

// What a section says first: the tools it is about, as the agent knows them.
const sectionText = ({ tools, text }: ToolSection): string =>
  `Each of ${tools.map((pattern) => `\`${pattern}\``).join(', ')}: ${text}`;

export interface ToolBlockText {
  id: ToolBlockId;
  version: number;
  body: string;
}

/*
 * The blocks for a run that holds `tools` (the run's tool list, built-in and hub names), in the
 * order of TOOL_BLOCKS, each with only the sections whose tools the run holds. O(blocks x sections
 * x patterns x tools) time over small constants, O(output) memory.
 */
export const toolBlocksFor = (tools: ReadonlyArray<string>): Array<ToolBlockText> => {
  const hubNames = tools
    .filter((name) => name.startsWith(HUB_TOOL_PREFIX))
    .map((name) => name.slice(HUB_TOOL_PREFIX.length));
  return TOOL_BLOCKS.flatMap(({ id, version, sections }) => {
    const held = sections.filter((section) => holdsOneOf(section, hubNames));
    return held.length === 0 ? [] : [{ id, version, body: held.map(sectionText).join('\n\n') }];
  });
};
