import type { ReactElement } from 'react';

import type { PressView, Step } from '@shared/validation/Walkthrough';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { QueuedWait } from '@/components/ui/QueuedMessage';
import { Spinner } from '@/components/ui/Spinner';
import { useNow } from '@/lib/clock';
import { formatElapsed } from '@/lib/duration';

import { clockOf } from '../logic/walkthroughModel';
import { useReactionQueue } from '../reactions/ReactionsContext';

const panelClass =
  'mx-4 mt-3.5 flex flex-wrap items-start gap-2.5 rounded-control border bg-bg p-3 @max-[479px]/wt:mx-3 @max-[479px]/wt:mt-3';

const pressNames = {
  done: 'Done',
  skip: 'Skip',
  back: 'Back',
  answer: 'answer',
} as const;

const yourPress = (press: PressView): string => `Your ${pressNames[press.kind]}`;

export const PressPanel = ({
  press,
  agent,
  waitingStep,
  waiting,
  onRetry,
  retrying,
  retryProblem,
}: {
  readonly press: PressView;
  readonly agent: string;
  readonly waitingStep: Step | undefined;
  readonly waiting: boolean;
  readonly onRetry: () => void;
  readonly retrying: boolean;
  readonly retryProblem: string | null;
}): ReactElement | null => {
  const now = useNow();
  const queue = useReactionQueue();
  if (press.state === 'failed') {
    return (
      <div className={`${panelClass} border-warn-hair bg-warn-wash`}>
        <Icon name="warn" size={15} className="mt-0.5 text-warn" />
        <div className="min-w-0 flex-1">
          <p className="m-0 text-ui font-medium text-warn">Not delivered</p>
          <p className="m-0 mt-0.5 text-small text-dim">
            {press.failure ?? `The hub couldn’t reach ${agent}.`}
          </p>
          {retryProblem === null ? null : (
            <p role="alert" className="m-0 mt-1 text-small text-warn">
              {retryProblem}
            </p>
          )}
        </div>
        <Button
          variant="secondary"
          size="sm"
          aria-disabled={retrying ? true : undefined}
          onClick={() => {
            if (!retrying) {
              onRetry();
            }
          }}
          className="min-h-7 @max-[479px]/wt:min-h-11 @max-[479px]/wt:w-full"
        >
          <Icon name="retry" size={13} />
          Retry
        </Button>
      </div>
    );
  }
  if (!waiting) {
    return null;
  }
  if (press.state === 'queued') {
    return (
      <div className={`${panelClass} border-dashed border-acc-dash`}>
        <span className="mt-0.5 font-mono text-small text-dim">queued</span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-ui text-fg">
            {yourPress(press)} waits for {agent}
          </p>
          {queue === null ? null : (
            <div className="mt-0.5">
              <QueuedWait
                agent={agent}
                step={`${queue.step}${queue.since === null ? '' : `, ${formatElapsed(now - queue.since)}`}`}
                canForceSend={queue.canForceSend}
                onForceSend={queue.onForceSend}
                held={queue.held}
                align="start"
              />
            </div>
          )}
        </div>
      </div>
    );
  }
  const since = Date.parse(press.deliveredAt ?? press.createdAt);
  return (
    <div className={`${panelClass} border-line`}>
      <Spinner size={14} label="Waiting" />
      <div className="min-w-0 flex-1">
        <p className="m-0 text-ui text-fg">
          {agent} is choosing the next step ·{' '}
          <span className="font-mono">{formatElapsed(Math.max(0, now - since))}</span>
        </p>
        <p className="m-0 mt-0.5 text-small text-dim">
          {yourPress(press)} reached {agent} at {clockOf(press.deliveredAt ?? press.createdAt)}.
          {waitingStep === undefined
            ? ''
            : ` Step ${waitingStep.key.toUpperCase()}, “${waitingStep.title}”, depends on what it finds.`}
        </p>
      </div>
    </div>
  );
};
