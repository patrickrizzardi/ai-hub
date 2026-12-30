import type { PlanUsageRow } from '@shared/validation/UsageStats';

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

export const modelColours: Readonly<Record<string, string>> = {
  opus: 'bg-acc',
  sonnet: 'bg-ok',
  haiku: 'bg-warn',
  fable: 'bg-series-6',
};

const noAgentColour = 'bg-faint';

export const noAgentLabel = 'No agent';

const slotOf = (name: string): number => {
  let hash = 7;
  for (const char of name) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 1_000_003;
  }
  return hash % palette.length;
};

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
  readonly share: number;
  readonly colour: string;
}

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
