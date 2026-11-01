import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { BudgetStrip } from '@/components/ui/TokenSummary';
import { formatTokens } from '@/lib/tokens';

import type { AgentDetailView } from '../api/types';
import { PanelFigure, PanelSection } from '../components/PanelFigure';
import { BudgetItems } from './BudgetItems';
import { PromptDialog } from './PromptDialog';
import { usePromptTexts } from './usePromptTexts';

/**
 * The agent's prompt budget, as saved: what it sends the model before the first message, split
 * into the pieces the server measured, and what triggered rules can add on top. Each piece opens in
 * place to its text, and the whole prompt opens in a dialog. The text is read the first time either
 * is asked for, not with the agent. Opening state belongs to one agent: the panel is keyed by it.
 */
export const BudgetPanel = ({ agent }: { readonly agent: AgentDetailView }): ReactElement => {
  const { contextBreakdown: breakdown } = agent;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [entire, setEntire] = useState(false);
  // once the text has been asked for it stays wanted, so it is re-read when the agent changes
  const [asked, setAsked] = useState(false);
  const texts = usePromptTexts(agent, asked);
  const atLeast = breakdown.complete ? '' : 'at least ';
  const projects = agent.projectIds.length;

  const toggle = (key: string): void => {
    setAsked(true);
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) {
        next.add(key);
      }
      return next;
    });
  };

  return (
    <>
      <PanelFigure
        heading="Prompt budget"
        figure={formatTokens(breakdown.upFrontTokens)}
        note={`${atLeast}tokens before the first message`}
      />
      <div className="grid gap-3.5">
        <BudgetStrip
          label="Prompt budget"
          parts={breakdown.items.map((item) => ({ label: item.label, tokens: item.tokens }))}
        />
        <BudgetItems
          items={breakdown.items}
          texts={texts}
          open={open}
          onToggle={toggle}
        />
      </div>
      <Button
        variant="secondary"
        size="sm"
        aria-haspopup="dialog"
        className="w-full py-2!"
        onClick={() => {
          setAsked(true);
          setEntire(true);
        }}
      >
        <Icon name="file" size={15} />
        View entire prompt
      </Button>
      <PromptDialog agent={agent} texts={texts} open={entire} onOpenChange={setEntire} />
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
