import type { ReactElement } from 'react';

import type { Step, WalkthroughView } from '@shared/validation/Walkthrough';

import { Icon } from '@/components/ui/Icon';
import { Markdown } from '@/components/ui/Markdown';
import { cx } from '@/lib/cx';

import { answerWords, clockOf, finishedStepWords } from '../logic/walkthroughModel';
import { StepNotes } from './StepChanges';
import { outcomeMark, StepTag } from './StepParts';

const timeWords = (step: Step, bare: boolean): string => {
  const words = finishedStepWords(step);
  return bare && step.state === 'done' ? clockOf(step.resolvedAt) : words;
};

export const StepLine = ({
  view,
  step,
  open,
  onOpenChange,
  status,
  bare = false,
  bodyId,
}: {
  readonly view: WalkthroughView;
  readonly step: Step;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly status?: { readonly words: string; readonly failed: boolean };
  readonly bare?: boolean;
  readonly bodyId: string;
}): ReactElement => {
  const answer = answerWords(step);
  const removed = step.state === 'removed';
  const stuckThen =
    step.stuckAt === null
      ? ''
      : ` · stuck ${clockOf(step.stuckAt)}, then ${step.state === 'skipped' ? 'skipped' : 'done'}`;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => onOpenChange(!open)}
        className={cx(
          'flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 border-0 px-3 text-left font-sans text-ui text-prose hover:bg-hover @max-[479px]/wt:min-h-11',
          open ? 'bg-surface-2' : 'bg-transparent',
        )}
      >
        <span aria-hidden="true" className="grid w-3.5 flex-none place-items-center">
          {outcomeMark(step)}
        </span>
        <span className="min-w-5 flex-none font-mono text-meta text-dim">
          {step.key.toUpperCase()}
        </span>
        <span className="min-w-0 flex-1 truncate">
          <span className={removed ? 'text-dim line-through' : undefined}>{step.title}</span>
          {answer === null ? null : (
            <>
              {' · '}
              <span className="text-fg">{answer}</span>
            </>
          )}
          {removed && step.removed !== null && step.removed.reason !== '' ? (
            <span className="text-prose">{` · ${step.removed.reason}`}</span>
          ) : null}
          {stuckThen === '' ? null : <span className="text-dim">{stuckThen}</span>}
        </span>
        {step.added === null ? null : <StepTag tone="new">New</StepTag>}
        {step.edited === null ? null : <StepTag tone="edited">Edited</StepTag>}
        {removed ? <StepTag tone="removed">Removed</StepTag> : null}
        <span className="flex-none font-mono text-meta text-dim">
          {removed ? null : timeWords(step, bare)}
          {status === undefined ? null : (
            <>
              {' · '}
              <span className={status.failed ? 'text-warn' : undefined}>{status.words}</span>
            </>
          )}
        </span>
        <Icon
          name="chevron"
          size={12}
          className={cx(
            'text-dim transition-transform motion-reduce:transition-none',
            open && 'rotate-90',
          )}
        />
      </button>
      <div
        id={bodyId}
        hidden={!open}
        className="bg-surface-2 py-0.5 pr-3 pb-2.5 pl-14 text-ui text-prose @max-[479px]/wt:pl-3"
      >
        <StepNotes step={step} agent={view.agentName} startOpen={false} />
        <div className="max-w-[34em] text-fg">
          <Markdown source={step.body} size="bubble" />
        </div>
        {step.question === null ? null : (
          <p className="mt-1.5 mb-0 text-dim">{step.question.text}</p>
        )}
        {step.state === 'removed' ? null : (
          <p className="mt-1.5 mb-0 text-dim">
            Opening a step only shows it. {view.agentName} isn’t told.
          </p>
        )}
      </div>
    </>
  );
};
