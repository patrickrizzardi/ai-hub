import { toolCategory } from '../../../../shared/validation/ToolCatalog';
import { toolMapEntries } from '../../library/toolCatalog';
import type { LookAlike, ToolMapEntry } from '../../library/toolCatalog';
import { HUB_TOOL_PREFIX } from './toolBlocks';

export const TOOL_MAP_VERSION = 3;

export const TOOL_MAP_HEADER = [
  'Your hub and MCP tools are deferred: only their names and the lines below are loaded. Load a tool before its first call with ToolSearch (query "select:<full name>[,<full name>…]"; a hub tool\'s full name is mcp__hub__<name>). Loading a hub tool also shows the notes its tool group shares.',
  'One line per tool you hold, grouped.',
  '"not … (use …)" names a tool that could be mistaken for it; a line without it needs no such choice, or had no room to name one.',
  '"(use …)" is left out for a tool you don\'t hold.',
].join(' ');

export interface ToolMapBlockText {
  id: 'toolMap';
  version: number;
  body: string;
}

const shortName = (name: string): string =>
  name.startsWith(HUB_TOOL_PREFIX) ? name.slice(HUB_TOOL_PREFIX.length) : name;

const lookAlikeText = (lookAlike: LookAlike, isHeld: (name: string) => boolean): string | null => {
  if ('insteadText' in lookAlike) return `${lookAlike.notFor} (use ${lookAlike.insteadText})`;
  const held = lookAlike.instead.filter(isHeld);
  if (held.length === 0) return lookAlike.onlyIfHeld === true ? null : lookAlike.notFor;
  return `${lookAlike.notFor} (use ${held.join(', ')})`;
};

export const toolMapLine = (
  { useFor, lookAlikes }: Pick<ToolMapEntry, 'useFor' | 'lookAlikes'>,
  isHeld: (name: string) => boolean = () => true,
): string => {
  const clauses = lookAlikes.flatMap((lookAlike) => {
    const clause = lookAlikeText(lookAlike, isHeld);
    return clause === null ? [] : [clause];
  });
  return clauses.length === 0 ? useFor : `${useFor}; not ${clauses.join(', ')}`;
};

const REMOTE_TOOLS_LABEL = 'MCP server tools';

export const toolMapBlockFor = (
  tools: ReadonlyArray<string>,
  remoteToolLines: ReadonlyArray<string> = [],
): Array<ToolMapBlockText> => {
  if (!tools.some((name) => name.startsWith(HUB_TOOL_PREFIX)) && remoteToolLines.length === 0) {
    return [];
  }
  const held = new Set(tools);
  const isHeld = (name: string): boolean => held.has(name) || held.has(`${HUB_TOOL_PREFIX}${name}`);
  const mine = toolMapEntries().filter(({ name }) => held.has(name));
  const sections = toolCategory.flatMap((category) => {
    const inCategory = mine
      .filter((entry) => entry.category === category)
      .sort((a, b) => (shortName(a.name) < shortName(b.name) ? -1 : 1));
    const [first] = inCategory;
    return first === undefined
      ? []
      : [
          [
            first.categoryLabel,
            ...inCategory.map(
              (entry) => `- ${shortName(entry.name)}: ${toolMapLine(entry, isHeld)}`,
            ),
          ].join('\n'),
        ];
  });
  const remote =
    remoteToolLines.length === 0 ? [] : [[REMOTE_TOOLS_LABEL, ...remoteToolLines].join('\n')];
  return [
    {
      id: 'toolMap',
      version: TOOL_MAP_VERSION,
      body: [TOOL_MAP_HEADER, ...sections, ...remote].join('\n\n'),
    },
  ];
};
