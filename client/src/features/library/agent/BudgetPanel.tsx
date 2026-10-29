import type { ReactElement } from 'react';

import { BudgetBar } from '@/components/ui/TokenSummary';
import { formatTokens } from '@/lib/tokens';

import type { AgentDetailView } from '../api/types';
import { PanelFigure, PanelSection } from '../components/PanelFigure';

/**
 * The agent's prompt budget, as saved: what it sends the model before the first message, split
 * into the pieces the server measured, and what triggered rules can add on top.
 */
export const BudgetPanel = ({ agent }: { readonly agent: AgentDetailView }): ReactElement => {
  const { contextBreakdown: breakdown } = agent;
  const atLeast = breakdown.complete ? '' : 'at least ';
  const projects = agent.projectIds.length;
  return (
    <>
      <PanelFigure
        heading="Prompt budget"
        figure={formatTokens(breakdown.upFrontTokens)}
        note={`${atLeast}tokens before the first message`}
      />
      <BudgetBar
        label="Prompt budget"
        parts={breakdown.items.map((item) => ({ label: item.label, tokens: item.tokens }))}
      />
      {breakdown.onDemand.rules.length > 0 ? (
        <p className="m-0 text-small leading-normal text-dim">
          Up to{' '}
          <b className="font-mono font-medium text-fg">
            +{formatTokens(breakdown.onDemand.tokens)}
          </b>{' '}
          more when its {breakdown.onDemand.rules.length} glob and relevance rules fire
        </p>
      ) : null}
      <PanelSection heading="Used by">
        <span className="text-label text-dim">
          {projects === 0
            ? 'No projects yet: it cannot be launched anywhere'
            : `${projects} project${projects === 1 ? '' : 's'}`}
        </span>
      </PanelSection>
    </>
  );
};
