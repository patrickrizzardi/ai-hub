import { renderPromptHeader } from '../../library/promptText';
import { wrapPart } from '../platformPrompt';
import { PROMPT_TAGS } from '../../../../shared/utils/promptTags';
import type { ContextPiece } from './piece';

/*
 * The runbooks section: a fixed introduction, then one line per runbook, its name and description
 * and never its body, ordered by name, all inside a `runbooks` tag (wrapPart, platformPrompt.ts).
 * An agent with no runbooks gets no section at all.
 *
 * Each line is renderPromptHeader(runbook), the same function the count worker measures a runbook's
 * `headerTokens` on (library/tokenCounts.ts), so a stored count is the count of the line sent.
 * `tokens` is the sum of those stored counts. It leaves out the introduction, the line breaks and
 * the tag's wrapper, which are fixed hub text with no stored count: the introduction is
 * `fixedText`, there is one break before every line (a blank line after the introduction, then one
 * between lines), and the wrapper is counted for `tag`.
 */

// Bump whenever the introduction, the line layout or the tag changes, so a stored part names its text.
const VERSION = 2;

const TAG = PROMPT_TAGS.runbooks;

const INTRODUCTION =
  'These are the runbooks you have, each given by its name and description. Only the names ' +
  'and descriptions are in this session; the full text of a runbook is not available to you.';

interface IndexedRunbook {
  id: number;
  name: string;
  description: string;
  headerTokens: number | null;
}

export const runbookIndex = (runbooks: Array<IndexedRunbook>): ContextPiece | null => {
  if (runbooks.length === 0) return null;
  // plain string order, not localeCompare: what is sent must not depend on the locale
  const byName = [...runbooks].sort((a, b) => (a.name < b.name ? -1 : 1));
  const counts = byName.map((runbook) => runbook.headerTokens);
  return {
    part: {
      source: 'runbookIndex',
      version: VERSION,
      runbookIds: byName.map((runbook) => runbook.id),
      text: wrapPart(TAG, [INTRODUCTION, '', ...byName.map(renderPromptHeader)].join('\n')),
    },
    label: 'Runbooks',
    tokens: counts.includes(null) ? null : counts.reduce<number>((sum, n) => sum + (n ?? 0), 0),
    entries: byName.map(({ id, name, headerTokens }) => ({ id, name, tokens: headerTokens })),
    fixedText: INTRODUCTION,
    tag: TAG,
    joins: byName.length,
  };
};
