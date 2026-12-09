import { agentsBlock } from './agentsBlock';
import { artifactBlock } from './artifactBlock';
import { browserBlock } from './browserBlock';
import { fileBlock } from './fileBlock';
import { boardBlock } from './boardBlock';
import { gitBlock } from './gitBlock';
import { sshBlock } from './sshBlock';
import { libraryBlock } from './libraryBlock';
import { noteBlock } from './noteBlock';
import { planningBlock } from './planningBlock';
import { lessonBlock } from './lessonBlock';
import { ownerDecisionBlock } from './ownerDecisionBlock';
import { schedulerBlock } from './schedulerBlock';

export const HUB_TOOL_PREFIX = 'mcp__hub__';

export interface ToolSection {
  tools: ReadonlyArray<string>;
  text: string;
}

export interface ToolBlock {
  id: ToolBlockId;
  version: number;
  sections: ReadonlyArray<ToolSection>;
}

export type ToolBlockId =
  | 'gitTools'
  | 'sshTools'
  | 'agentTools'
  | 'libraryTools'
  | 'noteTools'
  | 'artifactTools'
  | 'browserTools'
  | 'fileTools'
  | 'boardTools'
  | 'planningTools'
  | 'lessonTools'
  | 'ownerDecisionTools'
  | 'schedulerTools';

export const TOOL_BLOCKS: ReadonlyArray<ToolBlock> = [
  gitBlock,
  sshBlock,
  agentsBlock,
  libraryBlock,
  noteBlock,
  artifactBlock,
  browserBlock,
  fileBlock,
  boardBlock,
  planningBlock,
  lessonBlock,
  ownerDecisionBlock,
  schedulerBlock,
];

const matches = (pattern: string, name: string): boolean =>
  pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

const holdsOneOf = (section: ToolSection, hubNames: ReadonlyArray<string>): boolean =>
  section.tools.some((pattern) => hubNames.some((name) => matches(pattern, name)));

const sectionText = ({ tools, text }: ToolSection): string =>
  `Each of ${tools.map((pattern) => `\`${pattern}\``).join(', ')}: ${text}`;

export interface ToolBlockText {
  id: ToolBlockId;
  version: number;
  body: string;
}

export const toolBlocksFor = (tools: ReadonlyArray<string>): Array<ToolBlockText> => {
  const hubNames = tools
    .filter((name) => name.startsWith(HUB_TOOL_PREFIX))
    .map((name) => name.slice(HUB_TOOL_PREFIX.length));
  return TOOL_BLOCKS.flatMap(({ id, version, sections }) => {
    const held = sections.filter((section) => holdsOneOf(section, hubNames));
    return held.length === 0 ? [] : [{ id, version, body: held.map(sectionText).join('\n\n') }];
  });
};
