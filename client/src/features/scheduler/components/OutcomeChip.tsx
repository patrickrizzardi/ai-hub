import type { ScheduledOutcome } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';

import type { BadgeTone } from '@/components/ui/Badge';
import { Badge } from '@/components/ui/Badge';

import { outcomeLabels } from '../logic/history';

const looks: Readonly<Record<ScheduledOutcome, { mark: string; tone: BadgeTone }>> = {
  nothingFound: { mark: '○', tone: 'neutral' },
  // anything that needs the owner's eye is amber
  reportedFindings: { mark: '●', tone: 'warn' },
  madeChanges: { mark: '✚', tone: 'ok' },
  // the two the hub writes: the run did not end in a report, which is also the owner's to look at
  unreported: { mark: '⚠', tone: 'warn' },
  failed: { mark: '✕', tone: 'crit' },
};

/**
 * What a run turned up, as a chip: a mark and the words, so the colour is never the only signal
 * (docs/mockups frame 10, "Outcome chips").
 */
export const OutcomeChip = ({ outcome }: { readonly outcome: ScheduledOutcome }): ReactElement => {
  const look = looks[outcome];
  return (
    <Badge tone={look.tone} size="sm" className="gap-[5px] text-meta">
      <span aria-hidden="true">{look.mark}</span>
      {outcomeLabels[outcome]}
    </Badge>
  );
};
