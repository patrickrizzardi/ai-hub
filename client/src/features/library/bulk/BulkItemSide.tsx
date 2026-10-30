import type { ReactElement } from 'react';

import { InlineNotice } from '@/components/ui/InlineNotice';
import { formatTokenDelta } from '@/lib/tokens';

import type { BulkItemRolesReview, ItemKind } from '../api/types';
import { PanelSection } from '../components/PanelFigure';

interface AgentImpact {
  readonly id: number;
  readonly name: string;
  readonly upFront: number;
  readonly onDemand: number;
  readonly complete: boolean;
}

/**
 * Each agent's prompt change, summed over the selected items: an item counts once per agent, even
 * when two role changes both move it.
 */
const impactOf = (preview: BulkItemRolesReview): Array<AgentImpact> => {
  const byAgent = new Map<number, AgentImpact>();
  for (const { changes } of preview.items) {
    const seen = new Set<number>();
    for (const { agents } of changes) {
      for (const { agent, delta } of agents) {
        if (seen.has(agent.id)) {
          continue;
        }
        seen.add(agent.id);
        const sofar = byAgent.get(agent.id);
        byAgent.set(agent.id, {
          id: agent.id,
          name: agent.name,
          upFront: (sofar?.upFront ?? 0) + delta.upFront,
          onDemand: (sofar?.onDemand ?? 0) + delta.onDemand,
          complete: (sofar?.complete ?? true) && delta.complete,
        });
      }
    }
  }
  return [...byAgent.values()].sort((a, b) => a.name.localeCompare(b.name));
};

const ImpactTable = ({
  kind,
  preview,
}: {
  readonly kind: ItemKind;
  readonly preview: BulkItemRolesReview | undefined;
}): ReactElement => {
  if (preview === undefined) {
    return <InlineNotice>Stage a role change to see which agents it reaches.</InlineNotice>;
  }
  const impact = impactOf(preview);
  if (impact.length === 0) {
    return (
      <InlineNotice>
        No agent&rsquo;s prompt changes: no agent gets these {kind}s by it.
      </InlineNotice>
    );
  }
  return (
    <div role="table" aria-label="Agents affected" className="grid">
      {impact.map((agent) => (
        <div
          key={agent.id}
          role="row"
          className="grid h-[34px] grid-cols-[1fr_auto] items-center gap-3 border-b border-line px-2.5 text-row"
        >
          <span role="cell" className="truncate font-medium">
            {agent.name}
          </span>
          <span role="cell" className="font-mono text-small text-acc">
            {formatTokenDelta(agent.upFront)}
            {agent.onDemand === 0 ? '' : ` · ${formatTokenDelta(agent.onDemand)} on trigger`}
            {agent.complete ? '' : '+'}
          </span>
        </div>
      ))}
    </div>
  );
};

/** The agents the staged role changes join to or take from the selected items, with the tokens. */
export const BulkItemSide = ({
  kind,
  preview,
}: {
  readonly kind: ItemKind;
  readonly preview: BulkItemRolesReview | undefined;
}): ReactElement => (
  <>
    <PanelSection heading="Agents affected">
      <span className="text-small text-dim">
        prompt tokens before the first message, if you save
      </span>
    </PanelSection>
    <ImpactTable kind={kind} preview={preview} />
  </>
);
