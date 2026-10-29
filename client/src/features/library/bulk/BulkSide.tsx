import type { ReactElement } from 'react';

import { InlineNotice } from '@/components/ui/InlineNotice';
import { formatTokenDelta, formatTokens } from '@/lib/tokens';

import type { Agent, BulkPreview } from '../api/types';
import { PanelSection } from '../components/PanelFigure';
import { useAgentDetails } from './BulkEditor';

/**
 * Each selected agent's prompt before the first message, now and after the staged changes, as the
 * server's preview counts them. Triggered rules are not in these totals.
 */
export const BulkSide = ({
  agents,
  preview,
}: {
  readonly agents: ReadonlyArray<Agent>;
  readonly preview: BulkPreview | undefined;
}): ReactElement => {
  const details = useAgentDetails(agents.map((agent) => agent.id));
  const deltas = new Map(preview?.agents.map((entry) => [entry.agent.id, entry.delta]) ?? []);
  const onDemand = preview?.agents.filter((entry) => entry.delta.onDemand !== 0) ?? [];
  return (
    <>
      <PanelSection heading="Prompt budget, before and after">
        <span className="text-small text-dim">tokens before the first message, if you save</span>
      </PanelSection>
      <div role="table" aria-label="Prompt budget before and after" className="grid">
        {agents.map((agent, index) => {
          const before = details[index]?.data?.contextBreakdown.upFrontTokens ?? null;
          const delta = deltas.get(agent.id)?.upFront ?? 0;
          return (
            <div
              key={agent.id}
              role="row"
              className="grid h-[34px] grid-cols-[1fr_auto_auto] items-center gap-3 border-b border-line px-2.5 text-row"
            >
              <span role="cell" className="truncate font-medium">
                {agent.name}
              </span>
              <span role="cell" className="font-mono text-small text-faint">
                {formatTokens(before)}
              </span>
              <span role="cell" className="font-mono text-small text-acc">
                → {formatTokens(before === null ? null : before + delta)}
              </span>
            </div>
          );
        })}
      </div>
      {onDemand.length > 0 ? (
        <InlineNotice tip="Glob and relevance rules load only when they fire, so they are not in these totals.">
          {onDemand
            .map((entry) => `${entry.agent.name} ${formatTokenDelta(entry.delta.onDemand)}`)
            .join(', ')}{' '}
          more when triggered rules fire
        </InlineNotice>
      ) : null}
    </>
  );
};
