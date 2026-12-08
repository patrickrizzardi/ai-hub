/*
 * The tool map: one line for each tool a run holds, saying what to use it for, so an agent picks
 * the right tool without reading every description. It is its own prompt block, apart from the
 * shared group text (toolBlocks.ts): that text is keyed per section, this is built per run from the
 * tools the run holds, built-in tools included. The lines are data of the tool catalog
 * (library/toolCatalog.ts, `useFor` and `lookAlikes`); this module only lays them out.
 */
import { toolCategory } from '../../../../shared/validation/ToolCatalog';
import { toolMapEntries } from '../../library/toolCatalog';
import type { LookAlike, ToolMapEntry } from '../../library/toolCatalog';
import { HUB_TOOL_PREFIX } from './toolBlocks';

export const TOOL_MAP_VERSION = 1;

// Says plainly why a line may or may not carry "not … (use …)", so a missing one is not a puzzle.
const TOOL_MAP_HEADER = [
  'One line per tool you hold, grouped.',
  'A line has "not … (use …)" only when another tool could be mistaken for it; a line without it has no look-alike.',
  '"(use …)" is left out for a tool you don\'t hold.',
].join(' ');

export interface ToolMapBlockText {
  id: 'toolMap';
  version: number;
  body: string;
}

const shortName = (name: string): string =>
  name.startsWith(HUB_TOOL_PREFIX) ? name.slice(HUB_TOOL_PREFIX.length) : name;

// The "not …" clause of one look-alike, or null when the run's tools leave nothing to warn about.
const lookAlikeText = (lookAlike: LookAlike, isHeld: (name: string) => boolean): string | null => {
  if ('insteadText' in lookAlike) return `${lookAlike.notFor} (use ${lookAlike.insteadText})`;
  const held = lookAlike.instead.filter(isHeld);
  if (held.length === 0) return lookAlike.onlyIfHeld === true ? null : lookAlike.notFor;
  return `${lookAlike.notFor} (use ${held.join(', ')})`;
};

// The map line of one tool, for a run that holds the tools `isHeld` says. Public so the tests and
// the line format they check are one function.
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

/*
 * The map for a run that holds `tools` (built-in and hub names), or no block when the run holds no
 * hub tool (a run with no hub tools has no choice between them to make). Groups follow the picker's
 * categories, tools by name. O(catalog) time, O(output) memory.
 */
export const toolMapBlockFor = (tools: ReadonlyArray<string>): Array<ToolMapBlockText> => {
  if (!tools.some((name) => name.startsWith(HUB_TOOL_PREFIX))) return [];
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
  return [
    { id: 'toolMap', version: TOOL_MAP_VERSION, body: [TOOL_MAP_HEADER, ...sections].join('\n\n') },
  ];
};
