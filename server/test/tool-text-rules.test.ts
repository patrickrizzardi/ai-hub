import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { hubTools } from '../../shared/validation/Claude';
import { hubBlocks } from '../modules/claude/platformPrompt';
import { HUB_TOOL_PREFIX, TOOL_BLOCKS } from '../modules/claude/toolGroups/toolBlocks';
import { TOOL_MAP_HEADER, toolMapLine } from '../modules/claude/toolGroups/toolMap';
import { hubToolsToMeasure } from '../modules/claude/tools';
import { toolMapEntries } from '../modules/library/toolCatalog';

/*
 * Hub Tool Text Protocol (rule 114), the checklist items a program can grade, run over every text
 * the hub ships to an agent: each hub tool's description and field texts, each block section, the
 * hub-wide blocks and each map line. Items 19 and 20 are tool-map.test.ts's.
 */

type Place = 'description' | 'field' | 'block section' | 'hub-wide block' | 'map line';

interface TextUnit {
  // a tool's name, or "block <id>" for a block section
  owner: string;
  place: Place;
  // the field's path, or the section's tools
  detail: string;
  text: string;
  // the hub tools whose agents read this text
  tools: ReadonlyArray<string>;
  // the field's JSON schema node, for a field
  node?: Record<string, unknown> | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const fieldUnits = (
  node: unknown,
  path: string,
  tool: string,
  found: Array<TextUnit>,
): Array<TextUnit> => {
  if (!isRecord(node)) return found;
  if (typeof node['description'] === 'string')
    found.push({
      owner: tool,
      place: 'field',
      detail: path,
      text: node['description'],
      tools: [tool],
      node,
    });
  for (const [key, child] of Object.entries(node)) {
    if (key === 'description' && typeof child === 'string') continue;
    if (Array.isArray(child))
      child.forEach((item, index) => fieldUnits(item, `${path}.${key}${index}`, tool, found));
    else fieldUnits(child, key === 'properties' ? path : `${path}.${key}`, tool, found);
  }
  return found;
};

const matchesTool = (pattern: string, name: string): boolean =>
  pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

const collectUnits = (): Array<TextUnit> => {
  const { tools } = hubToolsToMeasure([...hubTools], { toolTimeoutMs: 600_000, waitMs: 597_000 });
  const toolNames = tools.map(({ name }) => name);
  const units: Array<TextUnit> = [];
  for (const { name, description, inputSchema } of tools) {
    units.push({
      owner: name,
      place: 'description',
      detail: '',
      text: description,
      tools: [name],
    });
    const schema = z.toJSONSchema(z.object(inputSchema as z.ZodRawShape), {
      target: 'draft-7',
      io: 'input',
    });
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [field, node] of Object.entries(properties)) fieldUnits(node, field, name, units);
  }
  for (const block of TOOL_BLOCKS)
    for (const section of block.sections)
      units.push({
        owner: `block ${block.id}`,
        place: 'block section',
        detail: section.tools.join(', '),
        text: section.text,
        tools: toolNames.filter((name) =>
          section.tools.some((pattern) => matchesTool(pattern, name)),
        ),
      });
  for (const part of hubBlocks)
    units.push({
      owner: `block ${part.id}`,
      place: 'hub-wide block',
      detail: '',
      text: part.text,
      tools: [],
    });
  for (const entry of toolMapEntries()) {
    const name = entry.name.startsWith(HUB_TOOL_PREFIX)
      ? entry.name.slice(HUB_TOOL_PREFIX.length)
      : entry.name;
    units.push({
      owner: name,
      place: 'map line',
      detail: '',
      text: toolMapLine(entry),
      tools: [name],
    });
  }
  units.push({
    owner: 'the tool map',
    place: 'map line',
    detail: 'header',
    text: TOOL_MAP_HEADER,
    tools: [],
  });
  return units;
};

interface Finding {
  item: number;
  title: string;
  rule: string;
  // the dodge this check particularly invites, named as not counting
  dodge: string;
  unit: TextUnit;
  offending: string;
  // every place, for a text found in several
  places?: ReadonlyArray<string>;
}

const WHERE = (unit: TextUnit): string =>
  unit.place === 'field'
    ? `${unit.owner}, field "${unit.detail}"`
    : unit.place === 'block section'
      ? `${unit.owner}, section for ${unit.detail}`
      : unit.place === 'description'
        ? `${unit.owner}, description`
        : unit.place === 'map line'
          ? `${unit.owner}, ${unit.detail === '' ? 'map line' : `map ${unit.detail}`}`
          : unit.owner;

const DODGES =
  'Fix the root cause: rewrite this text so it follows the rule, or delete it where it is not needed. ' +
  'These do not count as a fix: disabling or skipping this check, adding an allowlist or baseline entry, ' +
  'and rewording just enough to slip past the pattern while the text still breaks the rule.';

const messageOf = ({ item, title, rule, dodge, unit, offending, places }: Finding): string =>
  [
    `Hub Tool Text Protocol (rule 114) item ${item}, ${title}.`,
    `  Where: ${places === undefined ? WHERE(unit) : places.join('; ')}`,
    `  Offending text: "${offending}"`,
    `  The rule: ${rule}`,
    `  ${DODGES} Also not a fix: ${dodge}`,
  ].join('\n');

const expectNone = (findings: ReadonlyArray<Finding>): void => {
  if (findings.length > 0)
    throw new Error(`${findings.length} finding(s):\n\n${findings.map(messageOf).join('\n\n')}\n`);
};

const around = (text: string, index: number, length: number): string =>
  text
    .slice(Math.max(0, index - 40), index + length + 40)
    .replace(/\s+/g, ' ')
    .trim();

interface PatternCheck {
  item: number;
  title: string;
  rule: string;
  dodge: string;
  // the units the check reads
  reads: (unit: TextUnit) => boolean;
  patterns: ReadonlyArray<RegExp>;
}

const findPatterns = (check: PatternCheck, units: ReadonlyArray<TextUnit>): Array<Finding> =>
  units.filter(check.reads).flatMap((unit) =>
    check.patterns.flatMap((pattern) => {
      const flagged = new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`);
      return [...unit.text.matchAll(flagged)].map((match) => ({
        item: check.item,
        title: check.title,
        rule: check.rule,
        dodge: check.dodge,
        unit,
        offending: around(unit.text, match.index ?? 0, match[0].length),
      }));
    }),
  );

const everyText = (): boolean => true;
const fieldOnly = (unit: TextUnit): boolean => unit.place === 'field';

// Item 9. "no longer" and "renamed" also say a present fact ("no longer exists", "only renamed"),
// so only the forms that tell what a tool or field once did are matched.
const HISTORY: PatternCheck = {
  item: 9,
  title: 'no history',
  rule: 'Text says what the tool does now. It does not say what changed, what it used to do, or what it was called.',
  dodge:
    'swapping the flagged word for a synonym that still tells what changed or what the tool once did.',
  reads: everyText,
  patterns: [
    /\bused to\b/i,
    /\bpreviously\b/i,
    /\bformerly\b/i,
    /\b(?:was|were|has been|have been) (?:changed|renamed|replaced|removed|dropped)\b/i,
    /\b(?:renamed|replaced) (?:from|to)\b/i,
    /\b(?:old|former|earlier|previous) (?:name|version|behaviou?r|wording)\b/i,
    /\bno longer (?:does|do|takes|accepts|needs|requires|returns|gives|offers|supports|shows|runs|sends|writes|reads|lists|refuses|allows|has|holds)\b/i,
    /\bnow (?:also |only )?(?:takes|accepts|needs|requires|returns|gives|offers|supports|shows|refuses|allows)\b/i,
  ],
};

// Item 10. "note that" is matched where it opens a sentence, not the noun in "a note that is not yours".
const FILLER: PatternCheck = {
  item: 10,
  title: 'no filler or emphasis',
  rule: 'No filler words and no emphasis. Every sentence says a fact the agent needs, in plain words.',
  dodge:
    'swapping a flagged word for another filler or emphasis word, or putting the emphasis in capitals, bold or punctuation the pattern does not list.',
  reads: (unit) => unit.place !== 'hub-wide block',
  patterns: [
    /(?:^|[.;:!?()]\s*)note that\b/i,
    /\bplease\b/i,
    /\bsimply\b/i,
    /\bbasically\b/i,
    /\bactually\b/i,
    /\bmake sure\b/i,
    /\bbe sure\b/i,
    /\b(?:importantly|crucially)\b/i,
    /\b(?:IMPORTANT|CRITICAL|WARNING|MUST|NEVER|DO NOT)\b/,
    /\bALWAYS\b(?! (?:rules?|puts)\b)/,
    /(?<!["\u201c])\*\*[^*]+\*\*/,
    /!(?:\s|$)/,
  ],
};

// Item 11.
const HOLDER: PatternCheck = {
  item: 11,
  title: 'nothing says who holds the tool',
  rule: 'Text never says which agents hold the tool or that you hold it. The tool map lists what an agent holds.',
  dodge: 'rewording the sentence so it still says who holds the tool.',
  reads: everyText,
  patterns: [
    /\bevery agent has (?:this|the|these)\b/i,
    /\byou (?:have|hold) (?:this|the|these) tools?\b/i,
    /\b(?:agents?|sessions?|runs?) (?:that |who |which )?(?:hold|have|get) (?:this|these|the) tools?\b/i,
    /\bthis tool is (?:given|held|offered|available) (?:to|only)\b/i,
    /\bholds? this tool\b/i,
    /\ba (?:consultant|verifier|session) excepted\b/i,
  ],
};

/*
 * Item 14. The owner's name and the Library's agent names are the owner's data, kept in the
 * database, which a test cannot read; the shapes below catch a Library agent's title wherever it
 * is written, and the words are the names this hub's Library has used; an agent the owner names
 * otherwise is not caught.
 */
// The one place the names live. Names are matched with their capitals, so a common word that is
// also a name ("chief" in "chief executive") is not caught.
export const OWNER_WORDS = ['Chief', 'Patrick'];
export const LIBRARY_AGENT_TITLES = [
  'Library Architect',
  'Library Fixer',
  'Rule Author',
  'Adherence Fixer',
  'Director of Engineering',
  'Marketing Director',
  'Product Manager',
  'Test Fixer',
  'Code Fixer',
  'Contract Test Engineer',
];

const NAMES: PatternCheck = {
  item: 14,
  title: "no Library item and no owner's name",
  rule: "Text reads true for any owner, including one with an empty Library: no owner's name, no Library agent, rule, role or runbook by name.",
  dodge:
    'respelling or lowercasing a name, or naming the Library item by its description, so it is still named.',
  reads: everyText,
  patterns: [
    ...LIBRARY_AGENT_TITLES.map((title) => new RegExp(`\\b${title}\\b`)),
    ...OWNER_WORDS.map((name) => new RegExp(`\\b${name}\\b`)),
    /\bLibrary [A-Z][a-z]+\b/,
  ],
};

// Item 7: a field's text restates what its schema already shows. A limit the schema does not show
// belongs in the schema (zod .min, .max, .meta) so the agent reads it there; the text drops it.
const BOUND_UNITS =
  'characters?|chars|bytes|items?|entries|elements|ids|paths|files|lines|words|digits|letters';
const SCHEMA_RESTATED: PatternCheck = {
  item: 7,
  title: 'a field restates its schema',
  rule: 'A field text does not repeat its type, enum values, size or count bounds, "required" or default. Put a bound the agent must know in the schema (.min, .max, .meta) and delete it from the text.',
  dodge:
    'moving the bound into the tool description, another field or a spelled-out number such as "a hundred characters", or deleting the text where the agent needs the fact; put the bound in the schema.',
  reads: fieldOnly,
  patterns: [
    new RegExp(`\\b\\d[\\d,]*\\s*(?:to|-|–)\\s*\\d[\\d,]*\\s+(?:${BOUND_UNITS})\\b`, 'i'),
    new RegExp(
      `\\b(?:up to|at most|at least|no more than|no fewer than|a maximum of|a minimum of)\\s+\\d[\\d,]*(?:\\s+(?:${BOUND_UNITS})\\b)?`,
      'i',
    ),
    /\bbetween \d[\d,]* and \d[\d,]*\b/i,
    /(?:^|[.;:(,]\s*)(?:required|optional|mandatory)\b(?! (?:with|for|when|if|unless|only)\b)/i,
    /\b(?:is|are) (?:required|optional|mandatory)\b/i,
    /\bdefaults? (?:to|is|of|value)\b|\(default\)|(?<!by )\bdefault:/i,
  ],
};

const enumValuesOf = (node: Record<string, unknown>): Array<string> => {
  const values = Array.isArray(node['enum'])
    ? node['enum']
    : 'const' in node
      ? [node['const']]
      : [];
  return values.filter((value): value is string => typeof value === 'string');
};

const FILLER_WORDS = new Set([
  'a',
  'an',
  'the',
  'or',
  'and',
  'one',
  'of',
  'is',
  'are',
  'either',
  'to',
  'for',
  'can',
  'be',
  'values',
  'value',
  'options',
]);

// An enum field's text names at least two of its values and says little else: it is the schema's
// list again. A text that gives each value a meaning the name does not ("closes it without
// merging") is not just a list.
const enumListings = (units: ReadonlyArray<TextUnit>): Array<Finding> =>
  units.filter(fieldOnly).flatMap((unit) => {
    const values = unit.node === undefined ? [] : enumValuesOf(unit.node);
    if (values.length < 2) return [];
    const present = values.filter((value) =>
      new RegExp(`(?<![\\w-])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(
        unit.text,
      ),
    );
    if (present.length < 2) return [];
    let rest = unit.text.toLowerCase();
    for (const value of present) rest = rest.split(value.toLowerCase()).join(' ');
    const remaining = rest
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((word) => word !== '' && !FILLER_WORDS.has(word));
    return remaining.length > 3
      ? []
      : [
          {
            item: 7,
            title: 'a field restates its schema',
            rule: 'A field text does not list its enum values: the schema already does. Say what the field does or what each value changes, or delete the text.',
            dodge:
              'adding filler words around the listed values so the text looks longer than a list.',
            unit,
            offending: unit.text,
          },
        ];
  });

// Items 8 and the batch-level rule: a phrase said twice. Words are lowercased with punctuation
// dropped, so a different line break or quote does not hide a repeat.
const MIN_WORDS_BETWEEN_TEXTS = 10;
const MIN_WORDS_WITHIN_ONE_TOOL = 7;

const wordsOf = (text: string): Array<string> =>
  text
    .toLowerCase()
    .replace(/[`"'*]/g, '')
    .split(/\s+/)
    .map((word) => word.replace(/^[^\w<]+|[^\w>]+$/g, ''))
    .filter((word) => word !== '');

// A tool's own texts: its description, fields, map line and the block sections keyed to it. A
// repeat between two of them is the tool saying one thing twice; fields repeating each other is not.
const isOwnPair = (first: TextUnit, second: TextUnit): boolean => {
  const shared = first.tools.some((name) => second.tools.includes(name));
  const bothFields = first.place === 'field' && second.place === 'field';
  return shared && !bothFields;
};

interface RepeatedPhrase {
  phrase: string;
  units: Set<number>;
}

const longestSharedRun = (
  first: ReadonlyArray<string>,
  second: ReadonlyArray<string>,
  minimum: number,
): string | null => {
  let best = 0;
  let bestStart = 0;
  for (let i = 0; i < first.length; i += 1)
    for (let j = 0; j < second.length; j += 1) {
      let length = 0;
      while (
        i + length < first.length &&
        j + length < second.length &&
        first[i + length] === second[j + length]
      )
        length += 1;
      if (length > best) {
        best = length;
        bestStart = i;
      }
    }
  return best >= minimum ? first.slice(bestStart, bestStart + best).join(' ') : null;
};

const repeatedPhrases = (units: ReadonlyArray<TextUnit>): Array<RepeatedPhrase> => {
  const words = units.map(({ text }) => wordsOf(text));
  const shingleSize = Math.min(MIN_WORDS_BETWEEN_TEXTS, MIN_WORDS_WITHIN_ONE_TOOL);
  const index = new Map<string, Set<number>>();
  words.forEach((unitWords, unitIndex) => {
    for (let start = 0; start + shingleSize <= unitWords.length; start += 1) {
      const key = unitWords.slice(start, start + shingleSize).join(' ');
      const holders = index.get(key) ?? new Set<number>();
      holders.add(unitIndex);
      index.set(key, holders);
    }
  });
  const pairs = new Set<string>();
  for (const holders of index.values()) {
    const ordered = [...holders].sort((a, b) => a - b);
    for (let x = 0; x < ordered.length; x += 1)
      for (let y = x + 1; y < ordered.length; y += 1) pairs.add(`${ordered[x]}:${ordered[y]}`);
  }
  const byPhrase = new Map<string, Set<number>>();
  for (const pair of pairs) {
    const [firstIndex, secondIndex] = pair.split(':').map(Number) as [number, number];
    const first = units[firstIndex];
    const second = units[secondIndex];
    if (first === undefined || second === undefined) continue;
    const minimum = isOwnPair(first, second) ? MIN_WORDS_WITHIN_ONE_TOOL : MIN_WORDS_BETWEEN_TEXTS;
    const phrase = longestSharedRun(words[firstIndex] ?? [], words[secondIndex] ?? [], minimum);
    if (phrase === null) continue;
    const holders = byPhrase.get(phrase) ?? new Set<number>();
    holders.add(firstIndex);
    holders.add(secondIndex);
    byPhrase.set(phrase, holders);
  }
  const longestFirst = [...byPhrase.entries()].sort((a, b) => b[0].length - a[0].length);
  const kept: Array<RepeatedPhrase> = [];
  for (const [phrase, holders] of longestFirst) {
    const inside = kept.some(
      (other) => other.phrase.includes(phrase) && [...holders].every((u) => other.units.has(u)),
    );
    if (!inside) kept.push({ phrase, units: holders });
  }
  return kept;
};

const repeatFindings = (units: ReadonlyArray<TextUnit>): Array<Finding> =>
  repeatedPhrases(units).flatMap(({ phrase, units: holders }) => {
    const places = [...holders].flatMap((unitIndex) => {
      const unit = units[unitIndex];
      return unit === undefined ? [] : [WHERE(unit)];
    });
    const [firstHolder] = [...holders];
    const unit = units[firstHolder ?? 0];
    if (unit === undefined) return [];
    return [
      {
        item: 8,
        title: 'text repeated',
        rule: 'Say shared text once, in a block, and never repeat it in a tool, a field or the map. A tool and its own field never say one thing twice. Keep it in the block, or in one place, and say in each other place only what differs.',
        dodge:
          'changing a few words of the repeated sentence, moving the repeat to another tool or block, or deleting it from the one place where the agent needs it.',
        unit,
        offending: phrase,
        places,
      },
    ];
  });

const units = collectUnits();

describe('tool text, rule 114 checks on every hub tool, block and map line', () => {
  test('there are texts to check, from tools, fields, blocks and the map', () => {
    for (const place of ['description', 'field', 'block section', 'hub-wide block', 'map line'])
      expect(units.some((unit) => unit.place === place)).toBe(true);
    expect(units.filter((unit) => unit.place === 'description')).toHaveLength(hubTools.length);
  });

  // Medium tier. Bug caught: a field text repeating its schema (a size bound, "required", a default
  // or its enum values), which costs tokens in every session and goes stale when the schema changes.
  test('item 7: no field text restates its schema', () => {
    expectNone([...findPatterns(SCHEMA_RESTATED, units), ...enumListings(units)]);
  });

  // Medium tier. Bug caught: text describing a change ("renamed", "used to", "no longer takes")
  // instead of what the tool does now.
  test('item 9: no history', () => {
    expectNone(findPatterns(HISTORY, units));
  });

  // Medium tier. Bug caught: filler words and emphasis, which cost tokens and say nothing.
  test('item 10: no filler or emphasis', () => {
    expectNone(findPatterns(FILLER, units));
  });

  // Medium tier. Bug caught: text saying who holds the tool, true for one agent and wrong for another.
  test('item 11: nothing says who holds the tool', () => {
    expectNone(findPatterns(HOLDER, units));
  });

  // Medium tier. Bug caught: the owner's or a Library agent's name in text the hub ships to every
  // owner, wrong for any other owner.
  test("item 14: no Library item and no owner's name", () => {
    expectNone(findPatterns(NAMES, units));
  });

  // Medium tier. Bug caught: a sentence paid for twice, across tools, fields and block sections, or
  // a tool's description and its own field saying the same thing.
  test('item 8 and the batch level: no phrase appears twice', () => {
    expectNone(repeatFindings(units));
  });
});

describe('each check fails on a planted violation and passes on a clean text', () => {
  const planted = (
    place: Place,
    text: string,
    node?: Record<string, unknown>,
    tools: ReadonlyArray<string> = ['planted_tool'],
  ): TextUnit => ({ owner: 'planted_tool', place, detail: 'planted', text, tools, node });

  // Medium tier. Bug caught: a check whose pattern stopped matching (a refactor or a loosened
  // regex), which would let the rule it enforces be broken with the suite green.
  test.each([
    ['item 9 used to', HISTORY, 'It used to take a path; it takes a number.'],
    ['item 9 renamed', HISTORY, 'The field was renamed from branch to ref.'],
    ['item 9 no longer takes', HISTORY, 'The tool no longer takes a limit.'],
    ['item 10 note that', FILLER, 'Note that the card must exist.'],
    ['item 10 please', FILLER, 'Please give the card number.'],
    ['item 10 simply', FILLER, 'Simply leave it out.'],
    ['item 10 caps', FILLER, 'You MUST give an id.'],
    ['item 10 always in caps', FILLER, 'ALWAYS read the card first.'],
    ['item 11 every agent', HOLDER, 'Every agent has this tool, a consultant excepted.'],
    ['item 11 you have', HOLDER, 'You have this tool.'],
    ['item 14 library', NAMES, 'Ask the Library Architect for the change.'],
    ['item 14 shape', NAMES, 'Ask a Library Reviewer.'],
    ['item 14 owner', NAMES, 'Chief reads it in the Inbox.'],
    ['item 14 owner with a hyphen', NAMES, 'A Chief-approved copy.'],
    ['item 14 second owner word', NAMES, 'Patrick approves it.'],
    ['item 7 range', SCHEMA_RESTATED, 'One line, 1 to 120 characters'],
    ['item 7 up to', SCHEMA_RESTATED, 'Why you propose this, up to 2000 characters'],
    ['item 7 required', SCHEMA_RESTATED, 'The card number. Required.'],
    ['item 7 default', SCHEMA_RESTATED, 'How many; defaults to 5'],
    ['item 7 between', SCHEMA_RESTATED, 'A number between 1 and 50'],
    ['item 7 is optional', SCHEMA_RESTATED, 'The base branch; it is optional'],
    // the words the required exception once let through: only with, for, when, if, unless and only follow a real condition
    ['item 7 required to', SCHEMA_RESTATED, 'The lesson. Required to archive it.'],
    ['item 7 required in', SCHEMA_RESTATED, 'The id. Required in a plan.'],
    ['item 7 required on', SCHEMA_RESTATED, 'The id. Required on every call.'],
    ['item 7 required once', SCHEMA_RESTATED, 'The id. Required once.'],
    ['item 7 required until', SCHEMA_RESTATED, 'The id. Required until approved.'],
    ['item 7 required by', SCHEMA_RESTATED, 'The id. Required by the server.'],
  ] as Array<[string, PatternCheck, string]>)('%s is flagged', (_name, check, text) => {
    const found = findPatterns(check, [planted('field', text)]);
    expect(found.length).toBeGreaterThan(0);
    expect(check.dodge).not.toBe('');
    expect(messageOf(found[0] as Finding)).toContain(`Also not a fix: ${check.dodge}`);
  });

  // Medium tier. Bug caught: a check so broad it flags the clean present-tense wordings the
  // tools carry, which would push agents to dodge it.
  test.each([
    [HISTORY, 'Its agent no longer exists; a file listed as only renamed has no patch.'],
    [FILLER, 'A note that is not yours answers that there is no such note.'],
    [FILLER, 'An ALWAYS rule is in the prompt from the start.'],
    [FILLER, 'An ALWAYS puts the note in the prompt from the start.'],
    [HOLDER, 'Shared with agents holding a role you hold.'],
    [NAMES, 'Files are kept under .cache/chief-hub-jobs until read.'],
    [
      SCHEMA_RESTATED,
      'Required with lessonId; the repository default branch; optional with base only.',
    ],
  ] as Array<[PatternCheck, string]>)('clean wording passes: %#', (check, text) => {
    expect(findPatterns(check, [planted('field', text)])).toEqual([]);
  });

  // Medium tier. Bug caught: the enum check no longer reading the schema node.
  test('a field text listing its enum values is flagged', () => {
    const listing = planted('field', 'One of "open", "closed" or "all"', {
      enum: ['open', 'closed', 'all'],
    });
    expect(enumListings([listing])).toHaveLength(1);
    expect(messageOf(enumListings([listing])[0] as Finding)).toContain('Also not a fix: ');
    const meaningful = planted('field', '"closed" closes it without merging, "open" reopens it', {
      enum: ['open', 'closed'],
    });
    expect(enumListings([meaningful])).toEqual([]);
  });

  // Medium tier. Bug caught: the repeat check missing a repeated phrase across two tools, or a
  // tool's description and its own field, or flagging two different texts.
  test('a phrase in two tools, or in a tool and its own field, is flagged', () => {
    const phrase = 'shown to the owner beside the request when it needs approval, left out';
    const across = [
      { ...planted('field', `Reason: ${phrase}`), tools: ['one'] },
      { ...planted('field', `Why: ${phrase}`), tools: ['two'] },
    ];
    expect(repeatedPhrases(across)).toHaveLength(1);
    const own = [
      planted('description', 'The comment is read by the owner, rendered as markdown'),
      planted('field', 'Read by the owner, rendered as markdown'),
    ];
    expect(repeatedPhrases(own)).toHaveLength(1);
    const different = [
      { ...planted('field', 'A card number as read_board lists it'), tools: ['one'] },
      { ...planted('field', 'A plan id as read_board lists it'), tools: ['two'] },
    ];
    expect(repeatedPhrases(different)).toEqual([]);
    const [finding] = repeatFindings(across);
    const message = messageOf(finding as Finding);
    expect(message).toContain(phrase.replace(',', ''));
    expect(message).toContain('planted_tool, field "planted"; planted_tool, field "planted"');
    expect(message).toContain('Also not a fix: changing a few words');
    expect(() => expectNone(repeatFindings(across))).toThrow('item 8');
    expect(() => expectNone(repeatFindings(different))).not.toThrow();
  });

  // Medium tier. Bug caught: a failure message that lacks what the agent needs to fix the cause: the
  // tool, the field, the text, the item, and the dodges that do not count.
  test('a failure message names the where, the text, the item, the root-cause fix and the dodges', () => {
    const message = messageOf({
      item: 9,
      title: 'no history',
      rule: HISTORY.rule,
      unit: { ...planted('field', 'x'), owner: 'move_task', detail: 'reason' },
      offending: 'was renamed from',
      dodge: HISTORY.dodge,
    });
    expect(message).toContain('item 9');
    expect(message).toContain('move_task, field "reason"');
    expect(message).toContain('"was renamed from"');
    expect(message).toContain('Fix the root cause');
    expect(message).toContain('disabling or skipping this check');
    expect(message).toContain('allowlist or baseline');
    expect(message).toContain('rewording just enough to slip past');
    expect(message).toContain(`Also not a fix: ${HISTORY.dodge}`);
  });
});
