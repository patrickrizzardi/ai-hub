import { DISPATCHER_TOOLS, LINE_KIND_ARROW } from '@shared/utils/orgChart';
import type { AgentPair, OrgEffect } from '@shared/utils/orgEdits';
import type { HubToolName } from '@shared/validation/Claude';
import type { OrgLineKind, OrgShape } from '@shared/validation/Org';

import type { ListEntry } from './changedFields';
import { joinAnd } from './changedFields';

/*
 * An org chart change in the owner's words (docs/org-write-design.md): what it does, worked out by
 * the shared orgEffectOf from the request's two shapes, and the chart's seats and lines before and
 * after. Pure: agents' names come in as a function, so nothing here reads the Library.
 */

/** An agent's name; one deleted since reads as `#id`. */
export type AgentName = (agentId: number) => string;

const pairWords = (pair: AgentPair, nameOf: AgentName): [string, string] => [
  nameOf(pair.from),
  nameOf(pair.to),
];

/** A list of hub tools by their short names, the dispatcher's eight as one phrase. */
const toolWords = (tools: ReadonlyArray<HubToolName>): string => {
  const dispatcher = DISPATCHER_TOOLS.every((tool) => tools.includes(tool));
  const rest = tools
    .filter((tool) => !dispatcher || !DISPATCHER_TOOLS.includes(tool))
    .map((tool) => tool.replace('mcp__hub__', ''));
  return joinAnd([...(dispatcher ? ['the dispatcher tools'] : []), ...rest]);
};

/**
 * What the change lets an agent do that it could not before, for the amber box: each dispatch and
 * consult gained. Null when it widens nothing.
 */
export const widenedText = (effect: OrgEffect, nameOf: AgentName): string | null => {
  const gains = [
    ...effect.dispatchGained.map((pair) => {
      const [from, to] = pairWords(pair, nameOf);
      return `${from} dispatch ${to}`;
    }),
    ...effect.consultGained.map((pair) => {
      const [from, to] = pairWords(pair, nameOf);
      return `${from} and ${to} consult each other`;
    }),
  ];
  return gains.length === 0 ? null : `This change lets ${joinAnd(gains)}`;
};

/** What the change does, one sentence each, in the order the owner weighs them. */
export const effectLines = (effect: OrgEffect, nameOf: AgentName): Array<string> => {
  const pair = (from: string, to: string, words: string): string => `${from} ${words} ${to}.`;
  const lines = [
    ...effect.dispatchGained.map((p) => pair(...pairWords(p, nameOf), 'can now dispatch')),
    ...effect.dispatchLost.map((p) => pair(...pairWords(p, nameOf), 'can no longer dispatch')),
    ...effect.consultGained.map((p) => {
      const [from, to] = pairWords(p, nameOf);
      return `${from} and ${to} can now consult each other.`;
    }),
    ...effect.consultLost.map((p) => {
      const [from, to] = pairWords(p, nameOf);
      return `${from} and ${to} can no longer consult each other.`;
    }),
    ...effect.observeGained.map((p) => {
      const [observer, watched] = pairWords(p, nameOf);
      return `${observer} can now observe ${watched}: it reads what is said in ${watched}'s sessions and can send suggestions into them. It cannot stop, change or dispatch anything.`;
    }),
    ...effect.observeLost.map((p) => {
      const [observer, watched] = pairWords(p, nameOf);
      return `${observer} can no longer observe ${watched}: it no longer sees ${watched}'s sessions or sends suggestions into them.`;
    }),
  ];
  const loose = new Set(effect.unattached);
  for (const id of effect.leaderless) {
    lines.push(
      loose.has(id)
        ? `${nameOf(id)} is left with no leader and no line from you: it becomes unattached.`
        : `${nameOf(id)} is left with no leader: no seat may dispatch it.`,
    );
  }
  for (const id of effect.unattached.filter((seat) => !effect.leaderless.includes(seat))) {
    lines.push(`${nameOf(id)} is unattached: no delegate line and no line from you.`);
  }
  if (effect.tools.length > 0) {
    const changes = effect.tools.map(({ agentId, gained, lost }) =>
      [
        nameOf(agentId),
        [
          ...(lost.length > 0 ? [`loses ${toolWords(lost)}`] : []),
          ...(gained.length > 0 ? [`gains ${toolWords(gained)}`] : []),
        ].join(' and '),
      ].join(' '),
    );
    lines.push(`Hub tools: ${changes.join('. ')}.`);
  }
  const reach =
    effect.dispatchLost.length +
    effect.consultLost.length +
    effect.observeLost.length +
    effect.tools.length;
  if (reach > 0) {
    lines.push(
      'Running sessions lose reach at once; new tools reach a session when it next starts.',
    );
  }
  return lines;
};

/** One row of the before and after table: a part of the chart, with what goes and what comes. */
export interface ChartRow {
  readonly key: 'seats' | 'delegate' | 'consult' | 'observe' | 'ownerLines';
  readonly label: string;
  readonly before: ReadonlyArray<ListEntry>;
  readonly after: ReadonlyArray<ListEntry>;
}

const marked = (
  own: ReadonlyArray<string>,
  other: ReadonlyArray<string>,
  mark: 'add' | 'del',
): Array<ListEntry> => own.map((label) => ({ label, mark: other.includes(label) ? null : mark }));

/** The parts of the chart the change touches, each as its entries before and after. */
export const chartRows = (
  before: OrgShape,
  after: OrgShape,
  nameOf: AgentName,
): Array<ChartRow> => {
  const linesOf = (shape: OrgShape, kind: OrgLineKind): Array<string> =>
    shape.lines
      .filter((line) => line.kind === kind)
      .map(({ from, to }) => `${nameOf(from)} ${LINE_KIND_ARROW[kind]} ${nameOf(to)}`);
  const parts: Array<[ChartRow['key'], string, (shape: OrgShape) => Array<string>]> = [
    ['seats', 'Seats', (shape) => shape.seats.map(nameOf)],
    ['delegate', 'Delegate lines', (shape) => linesOf(shape, 'delegate')],
    ['consult', 'Consult lines', (shape) => linesOf(shape, 'consult')],
    ['observe', 'Observe lines', (shape) => linesOf(shape, 'observe')],
    ['ownerLines', 'Lines from you', (shape) => shape.ownerLines.map(nameOf)],
  ];
  return parts.flatMap(([key, label, read]) => {
    const [was, now] = [read(before), read(after)];
    const same = was.length === now.length && was.every((entry) => now.includes(entry));
    return same
      ? []
      : [{ key, label, before: marked(was, now, 'del'), after: marked(now, was, 'add') }];
  });
};
