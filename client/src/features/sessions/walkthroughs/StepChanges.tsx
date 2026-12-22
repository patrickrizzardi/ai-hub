import type { ReactElement } from 'react';
import { useState } from 'react';

import type { Step, StepChange } from '@shared/validation/Walkthrough';

import { Button } from '@/components/ui/Button';

import { clockOf } from '../logic/walkthroughModel';
import { StepTag } from './StepParts';

const noteClass =
  'my-2 flex max-w-[calc(34em+20px)] flex-wrap items-baseline gap-2 border-l-2 border-acc-edge bg-acc-tint px-2.5 py-1.5 text-small leading-[1.4] text-prose';

const fieldWords: Record<StepChange['field'], string> = {
  title: 'Title',
  body: 'Text',
  question: 'Question',
  nextOpen: 'Next step',
};

const ChangeRows = ({ changes }: { readonly changes: ReadonlyArray<StepChange> }): ReactElement => (
  <div className="mb-2.5 max-w-[calc(34em+20px)] overflow-hidden rounded-control border border-line text-small">
    {changes.map((change) => (
      <div key={change.field}>
        <p className="m-0 flex gap-2 bg-crit-wash px-2.5 py-[5px] text-prose">
          <span aria-hidden="true" className="w-2.5 flex-none font-mono text-crit">
            −
          </span>
          <span className="sr-only">{fieldWords[change.field]} before: </span>
          <span className="min-w-0 [overflow-wrap:anywhere] whitespace-pre-wrap">
            {change.from}
          </span>
        </p>
        <p className="m-0 flex gap-2 bg-ok-wash px-2.5 py-[5px] text-fg">
          <span aria-hidden="true" className="w-2.5 flex-none font-mono text-ok">
            +
          </span>
          <span className="sr-only">{fieldWords[change.field]} now: </span>
          <span className="min-w-0 [overflow-wrap:anywhere] whitespace-pre-wrap">{change.to}</span>
        </p>
      </div>
    ))}
  </div>
);

export const StepNotes = ({
  step,
  agent,
  startOpen,
}: {
  readonly step: Step;
  readonly agent: string;
  readonly startOpen: boolean;
}): ReactElement => {
  const [showing, setShowing] = useState(startOpen);
  return (
    <>
      {step.added === null ? null : (
        <p className={noteClass}>
          <StepTag tone="new">New</StepTag>
          <span>
            {agent} added this step at {clockOf(step.added.at)}
            {step.added.reason === '' ? '.' : `: ${step.added.reason}`}
          </span>
        </p>
      )}
      {step.edited === null ? null : (
        <>
          <p className={noteClass}>
            <StepTag tone="edited">Edited</StepTag>
            <span>
              {agent} changed this step at {clockOf(step.edited.at)}
              {step.edited.reason === '' ? '.' : `: ${step.edited.reason}`}
            </span>
            {step.edited.changes.length === 0 ? null : (
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={showing}
                onClick={() => setShowing(!showing)}
                className="min-h-7 px-1.5 py-0"
              >
                {showing ? 'Hide what changed' : 'What changed'}
              </Button>
            )}
          </p>
          {showing ? <ChangeRows changes={step.edited.changes} /> : null}
        </>
      )}
    </>
  );
};
