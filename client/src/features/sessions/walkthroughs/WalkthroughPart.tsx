import type { ReactElement } from 'react';
import { useId } from 'react';

import type { PressView, Step, StepAnswer, WalkthroughView } from '@shared/validation/Walkthrough';

import { useOpenRows, useRowOpen } from '../components/openRowsContext';
import { usePressWalkthrough, useRetryPress } from '../api/walkthroughs';
import type { WalkthroughDisplay } from '../logic/walkthroughPlacement';
import {
  counterWords,
  currentStepOf,
  lastPressOf,
  pressOfStep,
  waitingStepOf,
} from '../logic/walkthroughModel';
import { useReactions } from '../reactions/ReactionsContext';
import { StepLine } from './StepLine';
import { clearStuckNote, setStuckNote, useStuckNote } from './stuckNotes';
import type { CardLock } from './WalkthroughCard';
import { WalkthroughCard } from './WalkthroughCard';
import { WalkthroughRecord } from './WalkthroughRecord';

const stepRowKey = (view: WalkthroughView, stepKey: string): string =>
  `walkthrough-${view.id}-step-${stepKey}`;

const foldStatusOf = (
  press: PressView | undefined,
): { words: string; failed: boolean } | undefined => {
  if (press?.state === 'queued') {
    return { words: 'sent', failed: false };
  }
  if (press?.state === 'failed') {
    return { words: 'not delivered', failed: true };
  }
  return undefined;
};

const stuckKeyOf = (stuckBeforeSend: boolean, current: Step | undefined): string | null => {
  if (current === undefined) {
    return null;
  }
  return stuckBeforeSend || current.state === 'stuck' ? current.key : null;
};

const FoldedStep = ({
  view,
  stepKey,
  rowKey,
}: {
  readonly view: WalkthroughView;
  readonly stepKey: string;
  readonly rowKey: string;
}): ReactElement | null => {
  const [open, setOpen] = useRowOpen(rowKey);
  const id = useId();
  const step = view.steps.find((held) => held.key === stepKey);
  if (step === undefined) {
    return null;
  }
  const status = foldStatusOf(pressOfStep(view, step));
  return (
    <div className="@container/wt min-w-0">
      <div className="mb-2 ml-6 min-w-0 overflow-hidden rounded-control border border-l-2 border-line border-l-acc-edge @max-[639px]:ml-0">
        <StepLine
          view={view}
          step={step}
          open={open}
          onOpenChange={setOpen}
          bodyId={`${id}-body`}
          {...(status === undefined ? {} : { status })}
        />
      </div>
    </div>
  );
};

const LiveCard = ({ view }: { readonly view: WalkthroughView }): ReactElement => {
  const reactions = useReactions();
  const sessionId = reactions?.sessionId ?? view.liveSessionId;
  const rows = useOpenRows();
  const press = usePressWalkthrough();
  const retry = useRetryPress();
  const note = useStuckNote(sessionId);
  const current = currentStepOf(view);
  const waitingStep = waitingStepOf(view);
  const handedOff = view.liveSessionId !== sessionId;
  let lock: CardLock | null = null;
  if (handedOff) {
    lock = { kind: 'handedOff', successorId: view.liveSessionId };
  } else if (reactions?.retired === true) {
    lock = { kind: 'retired' };
  }
  const mine = note !== undefined && note.walkthroughId === view.id ? note : undefined;
  const stuckBeforeSend = mine !== undefined && mine.stepKey === current?.key;
  const stuckKey = stuckKeyOf(stuckBeforeSend, current);
  const send = (body: { kind: 'done' | 'skip' | 'back' | 'answer'; answer?: StepAnswer }): void => {
    if (current === undefined) {
      return;
    }
    if (stuckBeforeSend) {
      clearStuckNote(sessionId);
    }
    press.mutate({ walkthroughId: view.id, body: { stepKey: current.key, ...body } });
  };
  return (
    <div className="@container/wt min-w-0">
      <div className="mb-3">
        <WalkthroughCard
          view={view}
          current={current}
          waitingStep={waitingStep}
          lock={lock}
          stuckKey={stuckKey}
          stuckBeforeSend={stuckBeforeSend}
          latestPress={lastPressOf(view)}
          pending={press.isPending}
          problem={press.error?.message ?? null}
          retrying={retry.isPending}
          retryProblem={retry.error?.message ?? null}
          onPress={(kind) => send({ kind })}
          onAnswer={(answer) => send({ kind: 'answer', answer })}
          onStuck={() => {
            if (current !== undefined) {
              setStuckNote({
                sessionId,
                walkthroughId: view.id,
                stepKey: current.key,
                label: `Stuck on ${counterWords(view, current).toLowerCase()} · ${current.title}`,
              });
            }
          }}
          onRetry={(pressId) => retry.mutate(pressId)}
          onOpenStep={(stepKey) => rows.setOpen(stepRowKey(view, stepKey), true)}
        />
      </div>
    </div>
  );
};

export const WalkthroughPart = ({
  view,
  display,
  rowKey,
}: {
  readonly view: WalkthroughView;
  readonly display: WalkthroughDisplay;
  readonly rowKey: string;
}): ReactElement | null => {
  if (display.as === 'step') {
    return <FoldedStep view={view} stepKey={display.stepKey} rowKey={rowKey} />;
  }
  if (display.as === 'record') {
    return <RecordPart view={view} rowKey={rowKey} />;
  }
  return <LiveCard view={view} />;
};

const RecordPart = ({
  view,
  rowKey,
}: {
  readonly view: WalkthroughView;
  readonly rowKey: string;
}): ReactElement => {
  const [open, setOpen] = useRowOpen(rowKey);
  return <WalkthroughRecord view={view} open={open} onOpenChange={setOpen} />;
};
