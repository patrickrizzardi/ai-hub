import type { ReactElement } from 'react';

import type { Impact, ImpactLine } from '../logic/budget';
import { hasBudget } from '../logic/budget';
import type { Names } from '../logic/names';
import { whereText } from './OverBanner';

const SHOWN_LINES = 3;

const useText = (line: ImpactLine): string =>
  hasBudget(line.budgetTokens)
    ? `${line.before} → ${line.after} / ${line.budgetTokens}`
    : `${line.before} → ${line.after}`;

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * The budget impact box (docs/mockups/notes.html), under Trigger: what the always-on header of the
 * note being written does to the agents' budgets, and which agent it pushes over. The owner can
 * still save; only an agent's own create is refused. `impact` is null until an agent is picked.
 * It holds the header of a new note, or of an edit that changes what the budget counts.
 */
export const BudgetImpact = ({
  impact,
  editing,
  movesToRelevance,
  hasHeaderText,
  names,
}: {
  readonly impact: Impact | null;
  readonly editing: boolean;
  /** An edit that takes an always-on note off the budget. */
  readonly movesToRelevance: boolean;
  /** Whether a title or a Read when line has been typed. */
  readonly hasHeaderText: boolean;
  readonly names: Names;
}): ReactElement | null => {
  const lead = ((): string | null => {
    if (!editing && !hasHeaderText) {
      return 'Type a title and Read when line to see what it adds.';
    }
    if (impact === null || impact.lines.length === 0) {
      return null;
    }
    if (movesToRelevance) {
      return `Moving it to Relevance takes it off the budget of ${plural(impact.agentCount, 'agent')}.`;
    }
    return editing
      ? `Its header is about ${impact.headerTokens} tokens, for ${plural(impact.agentCount, 'agent')}.`
      : `Adds about ${impact.headerTokens} tokens ${impact.agentCount === 1 ? 'to 1 agent' : `to each of ${impact.agentCount} agents`}.`;
  })();
  if (lead === null) {
    return null;
  }
  const lines = impact?.lines ?? [];
  const pushed = impact?.pushedOver ?? [];
  return (
    <div
      role="status"
      className="grid gap-1.5 rounded-control bg-surface px-3 py-2.5 text-ui text-prose ring-1 ring-line ring-inset"
    >
      <span className="text-label font-medium text-dim">Always-on budget</span>
      <div>{lead}</div>
      {editing
        ? lines.slice(0, SHOWN_LINES).map((line) => (
            <div key={`${line.agentId}-${line.projectId}`}>
              {names.agent(line.agentId)} {whereText(line.projectId, names)}:{' '}
              <span className="font-mono">{useText(line)}</span>
            </div>
          ))
        : null}
      {editing && lines.length > SHOWN_LINES ? (
        <div className="text-dim">and {lines.length - SHOWN_LINES} more</div>
      ) : null}
      {pushed.length === 0 ? null : (
        <div className="text-warn">
          {pushed.slice(0, SHOWN_LINES).map((line, at) => (
            <span key={`${line.agentId}-${line.projectId}`}>
              {at === 0 ? '' : ', '}
              {names.agent(line.agentId)} goes to{' '}
              <span className="font-mono">
                {line.after} / {line.budgetTokens}
              </span>{' '}
              {whereText(line.projectId, names)}
            </span>
          ))}
          {pushed.length > SHOWN_LINES ? ` and ${pushed.length - SHOWN_LINES} more` : ''}. You can
          still save it; the agents can’t add always-on notes until they are back under.
        </div>
      )}
    </div>
  );
};
