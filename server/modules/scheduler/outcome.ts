import type { AgentOutcome } from '../../../shared/validation/Scheduler';

/*
 * What a scheduled run's closing reply says about itself (runText.ts asks for it): an OUTCOME line
 * with one of the three outcomes, and an ASSUMPTIONS list. Read leniently where it costs nothing
 * (any case, markdown emphasis around the label, a bullet before a list item, either order of the
 * two parts, trailing punctuation or text after the outcome) and strictly where it matters: the
 * OUTCOME value must start with one of the three, so a reply that says something else is
 * `unreported`, never guessed at. The last OUTCOME line counts, since
 * the closing reply ends with it.
 */

export const OUTCOME_LABELS: Record<AgentOutcome, string> = {
  nothingFound: 'Nothing found',
  reportedFindings: 'Reported findings',
  madeChanges: 'Made changes',
};

const ASSUMPTIONS_MAX = 50;
const ASSUMPTION_MAX_LENGTH = 500;

// markdown emphasis and a leading bullet or quote around a label, which a reply may add
const plain = (line: string): string => line.replaceAll(/[*_`]/g, '').replace(/^[\s>#-]+/, '');

const labelValue = (line: string, label: string): string | null => {
  const match = new RegExp(`^${label}\\s*:\\s*(.*)$`, 'i').exec(plain(line).trim());
  return match === null ? null : (match[1] ?? '').trim();
};

// The outcome a value starts with, at a word boundary: "Nothing found." and "Nothing found - all
// quiet" read as nothingFound, "Nothing foundation" and "Success" as none. Anything after the
// outcome is ignored.
const OUTCOME_START = (Object.entries(OUTCOME_LABELS) as Array<[AgentOutcome, string]>).map(
  ([outcome, label]) =>
    [outcome, new RegExp(`^${label.replace(' ', '\\s+')}\\b`, 'i')] as [AgentOutcome, RegExp],
);

const outcomeOf = (value: string): AgentOutcome | null =>
  OUTCOME_START.find(([, start]) => start.test(value))?.[0] ?? null;

const NO_ASSUMPTIONS = new Set(['none', 'n/a', 'na', 'no assumptions', 'nothing']);

const itemOf = (line: string): string =>
  line
    .trim()
    .replace(/^(?:[-*•]|\d+[.)])\s+/, '')
    .trim()
    .slice(0, ASSUMPTION_MAX_LENGTH);

/**
 * The outcome the reply's last OUTCOME line names (null when it has none or names something else)
 * and the assumptions it lists, one per line, with none for "none". O(n) time and memory in the
 * reply.
 */
export const readClosingReply = (
  reply: string,
): { outcome: AgentOutcome | null; assumptions: Array<string> } => {
  const lines = reply.split(/\r?\n/);
  const outcomeAt = lines.findLastIndex((line) => labelValue(line, 'OUTCOME') !== null);
  const outcome =
    outcomeAt === -1 ? null : outcomeOf(labelValue(lines[outcomeAt] ?? '', 'OUTCOME') ?? '');
  const assumptionsAt = lines.findLastIndex((line) => labelValue(line, 'ASSUMPTIONS') !== null);
  if (assumptionsAt === -1) return { outcome, assumptions: [] };
  const inline = labelValue(lines[assumptionsAt] ?? '', 'ASSUMPTIONS') ?? '';
  const following: Array<string> = [];
  for (const line of lines.slice(assumptionsAt + 1)) {
    if (labelValue(line, 'OUTCOME') !== null) break;
    following.push(line);
  }
  const items = [inline, ...following]
    .map(itemOf)
    .filter((item) => item !== '' && !NO_ASSUMPTIONS.has(item.toLowerCase().replace(/\.$/, '')));
  return { outcome, assumptions: items.slice(0, ASSUMPTIONS_MAX) };
};
