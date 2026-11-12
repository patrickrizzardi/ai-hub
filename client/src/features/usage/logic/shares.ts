import type { PlanUsageRow } from '@shared/validation/UsageStats';

/*
 * The Plans lens's "Share by agent" bar (docs/mockups/usage.html, `stack` and `AGCOL`): one segment
 * per agent, as wide as its share of the plan's tokens, in the agent's own colour. The colours are
 * the theme's series tokens (styles/index.css); the class names are written out so the stylesheet
 * keeps them.
 */

const palette = [
  'bg-series-1',
  'bg-series-2',
  'bg-series-3',
  'bg-series-4',
  'bg-series-5',
  'bg-series-6',
  'bg-series-7',
  'bg-series-8',
  'bg-series-9',
  'bg-series-10',
  'bg-series-11',
  'bg-series-12',
  'bg-series-13',
  'bg-series-14',
] as const;

/** The colours of the models, in the model mix and the Trends chart (written out for the stylesheet). */
export const modelColours: Readonly<Record<string, string>> = {
  opus: 'bg-acc',
  sonnet: 'bg-ok',
  haiku: 'bg-warn',
  fable: 'bg-series-6',
};

/** Sessions with no agent have no colour of their own: the neutral grey, never a series colour. */
const noAgentColour = 'bg-faint';

/** The label a segment and the legend use for sessions of no agent. */
export const noAgentLabel = 'No agent';

/** A polynomial string hash: the same name always starts at the same palette slot. */
const slotOf = (name: string): number => {
  let hash = 7;
  for (const char of name) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 1_000_003;
  }
  return hash % palette.length;
};

/**
 * One colour per agent name: its own slot of the palette, so an agent keeps its colour from one
 * plan, range and reload to the next. When two names in the same answer land on the same slot, the
 * one later in alphabetical order takes the next free slot, so no two agents on screen share a
 * colour (past 14 agents the palette repeats).
 */
export const agentColours = (names: ReadonlyArray<string>): ReadonlyMap<string, string> => {
  const taken = new Set<number>();
  const colours = new Map<string, string>();
  for (const name of [...new Set(names)].sort()) {
    let slot = slotOf(name);
    for (let tries = 0; tries < palette.length && taken.has(slot); tries += 1) {
      slot = (slot + 1) % palette.length;
    }
    taken.add(slot);
    colours.set(name, palette[slot] ?? noAgentColour);
  }
  return colours;
};

export interface ShareSegment {
  readonly label: string;
  readonly tokens: number;
  /** 0 to 1, of the plan's tokens. */
  readonly share: number;
  readonly colour: string;
}

/** The plan's bar: its agents' tokens, most first, as shares of the plan's tokens. */
export const shareSegments = (
  row: Pick<PlanUsageRow, 'tokens' | 'byAgent'>,
  colours: ReadonlyMap<string, string>,
): Array<ShareSegment> =>
  row.tokens <= 0
    ? []
    : row.byAgent
        .filter((part) => part.tokens > 0)
        .map((part) => ({
          label: part.name ?? noAgentLabel,
          tokens: part.tokens,
          share: part.tokens / row.tokens,
          colour: part.name === null ? noAgentColour : (colours.get(part.name) ?? noAgentColour),
        }));

/** The legend over the table: every agent the plans spent on, most tokens first. */
export const legendEntries = (
  rows: ReadonlyArray<Pick<PlanUsageRow, 'byAgent'>>,
  colours: ReadonlyMap<string, string>,
): Array<{ readonly label: string; readonly colour: string }> => {
  const totals = new Map<string | null, number>();
  for (const row of rows) {
    for (const part of row.byAgent) {
      totals.set(part.name, (totals.get(part.name) ?? 0) + part.tokens);
    }
  }
  return [...totals]
    .sort(([, a], [, b]) => b - a)
    .map(([name]) => ({
      label: name ?? noAgentLabel,
      colour: name === null ? noAgentColour : (colours.get(name) ?? noAgentColour),
    }));
};
