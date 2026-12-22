import type { ReactElement, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import type { PressView, Step, StepAnswer, WalkthroughView } from '@shared/validation/Walkthrough';
import { WALKTHROUGH_RETIRED_MESSAGE } from '@shared/validation/Walkthrough';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Markdown } from '@/components/ui/Markdown';
import { WaitPulse } from '@/components/ui/QuestionCard';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import {
  clockOf,
  counterOf,
  counterWords,
  hasStepBefore,
  nextStepOf,
} from '../logic/walkthroughModel';
import { PressPanel } from './PressPanel';
import { StepNotes } from './StepChanges';
import { StepNumber, StepTag } from './StepParts';
import type { QuestionFormState } from './StepQuestionForm';
import { answerOf, emptyQuestionForm, questionNeed, StepQuestionForm } from './StepQuestionForm';
import { StepStations } from './StepStations';

export type CardLock =
  { readonly kind: 'retired' } | { readonly kind: 'handedOff'; readonly successorId: string };

export interface CardPress {
  readonly kind: 'done' | 'skip' | 'back';
}

interface WalkthroughCardProps {
  readonly view: WalkthroughView;
  readonly current: Step | undefined;
  readonly waitingStep: Step | undefined;
  readonly lock: CardLock | null;
  readonly stuckKey: string | null;
  readonly stuckBeforeSend: boolean;
  readonly latestPress: PressView | undefined;
  readonly pending: boolean;
  readonly problem: string | null;
  readonly retrying: boolean;
  readonly retryProblem: string | null;
  readonly onPress: (kind: 'done' | 'skip' | 'back') => void;
  readonly onAnswer: (answer: StepAnswer) => void;
  readonly onStuck: () => void;
  readonly onRetry: (pressId: string) => void;
  readonly onOpenStep: (stepKey: string) => void;
}

const waitingHintOf = (press: PressView | undefined, agent: string): string => {
  if (press?.state === 'queued') {
    return `The card moves on once ${agent} has your press.`;
  }
  if (press?.state === 'failed') {
    return 'Your press is kept until you retry.';
  }
  return 'Back, Stuck and Skip return once the next step shows.';
};

const hintOf = ({
  view,
  step,
  stuckBeforeSend,
  waiting,
  press,
  need,
}: {
  readonly view: WalkthroughView;
  readonly step: Step | undefined;
  readonly stuckBeforeSend: boolean;
  readonly waiting: boolean;
  readonly press: PressView | undefined;
  readonly need: string;
}): string => {
  const agent = view.agentName;
  if (waiting) {
    return waitingHintOf(press, agent);
  }
  if (step?.state === 'stuck') {
    return 'Done still works if you sort it out yourself.';
  }
  if (stuckBeforeSend) {
    return 'Clear the note in the message box to undo Stuck.';
  }
  if (step?.question !== null && step?.question !== undefined) {
    return need === '' ? `${agent} gets your answer and the next step shows.` : need;
  }
  return press?.state === 'failed'
    ? 'Your press is kept until you retry.'
    : `Each press goes to ${agent} at once.`;
};

const doneLabel = (view: WalkthroughView, step: Step): string =>
  nextStepOf(view, step) === undefined && !step.nextOpen ? 'Done · finish' : 'Done';

const nextWords = (view: WalkthroughView, step: Step): string => {
  const next = nextStepOf(view, step);
  if (next !== undefined) {
    return `${next.key.toUpperCase()} ${next.title}`;
  }
  return step.nextOpen ? `${view.agentName} picks the next step` : 'Last step';
};

const stepToneOf = (quiet: boolean, stuck: boolean): 'quiet' | 'stuck' | 'live' => {
  if (quiet) {
    return 'quiet';
  }
  return stuck ? 'stuck' : 'live';
};

interface Gate {
  readonly locked: boolean;
  readonly lockReason: string | null;
  readonly run: (action: () => void) => () => void;
}

const withTip = (gate: Gate, button: ReactElement, extra: string | null): ReactElement => {
  const tip = gate.lockReason ?? extra;
  return tip === null ? button : <Tooltip content={tip}>{button}</Tooltip>;
};

const CardHead = ({
  view,
  shown,
  quiet,
  live,
}: {
  readonly view: WalkthroughView;
  readonly shown: Step | undefined;
  readonly quiet: boolean;
  readonly live: boolean;
}): ReactElement => {
  const counter = counterOf(view, shown);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-3 pt-2.5 font-mono text-micro leading-none font-medium tracking-[0.06em] uppercase">
        <span className={cx('inline-flex items-center gap-[7px]', quiet ? 'text-dim' : 'text-acc')}>
          {!quiet && live ? <WaitPulse /> : null}
          Walkthrough
        </span>
        <span className="font-sans text-small font-normal tracking-[0.02em] text-dim normal-case">
          {view.agentName} · {clockOf(view.createdAt)}
        </span>
        <span className="ml-auto tracking-[0.04em] text-dim">
          Step <b className="font-medium text-fg">{counter.number}</b>
          {counter.tail}
        </span>
      </div>
      <h3 className="m-0 px-3 pt-1.5 text-body font-semibold [overflow-wrap:anywhere] text-fg">
        {view.title}
      </h3>
    </>
  );
};

const LockNotices = ({
  lock,
  current,
  agent,
}: {
  readonly lock: CardLock | null;
  readonly current: Step | undefined;
  readonly agent: string;
}): ReactElement | null => {
  if (lock === null) {
    return null;
  }
  if (lock.kind === 'retired') {
    return (
      <p className="mx-3 mt-3 mb-0 rounded-control border border-line bg-surface-2 px-2.5 py-2 text-small text-prose">
        {WALKTHROUGH_RETIRED_MESSAGE}
      </p>
    );
  }
  return (
    <p className="mx-3 mt-3 mb-0 flex flex-wrap items-baseline gap-x-2 rounded-control border border-line bg-surface-2 px-2.5 py-2 text-small text-prose">
      <span>
        {agent} handed this session off. The walkthrough continues there
        {current === undefined ? '' : `, at step ${current.key.toUpperCase()}`}.
      </span>
      <Link
        to={`?id=${lock.successorId}`}
        className="border-0 border-b border-acc-dash text-acc no-underline hover:text-acc-2"
      >
        Open the new session ›
      </Link>
    </p>
  );
};

interface StepSectionProps {
  readonly view: WalkthroughView;
  readonly current: Step;
  readonly quiet: boolean;
  readonly stuck: boolean;
  readonly stuckBeforeSend: boolean;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  readonly form: QuestionFormState;
  readonly onFormChange: (next: QuestionFormState) => void;
  readonly onSubmit: () => void;
  readonly locked: boolean;
}

const StepSection = ({
  view,
  current,
  quiet,
  stuck,
  stuckBeforeSend,
  headingRef,
  form,
  onFormChange,
  onSubmit,
  locked,
}: StepSectionProps): ReactElement => {
  const agent = view.agentName;
  return (
    <div className="border-t border-line px-4 pt-3.5 @max-[479px]/wt:px-3 @max-[479px]/wt:pt-3">
      <div className="flex items-start gap-2.5">
        <StepNumber tone={stepToneOf(quiet, stuck)}>{current.key.toUpperCase()}</StepNumber>
        <h4
          ref={headingRef}
          tabIndex={-1}
          className="m-0 min-w-0 pt-px text-[clamp(16px,15px+0.3cqi,18px)] leading-[1.3] font-semibold [overflow-wrap:anywhere] outline-none"
        >
          {current.title}
          {stuck ? (
            <>
              {' '}
              <StepTag tone="stuck">Stuck</StepTag>
            </>
          ) : null}
        </h4>
      </div>
      <div className="mt-2 ml-[34px] @max-[479px]/wt:ml-0">
        <StepNotes step={current} agent={agent} startOpen />
        <Markdown source={current.body} size="chat" />
        {stuckBeforeSend && current.state !== 'stuck' ? (
          <p className="mt-3 mb-0 text-small text-dim">
            Write what you see in the message box below. It goes to {agent} with this step attached.
          </p>
        ) : null}
        {current.state === 'stuck' && current.stuckText !== null ? (
          <p className="mt-3 mb-0 text-small text-prose">
            You said at {clockOf(current.stuckAt)}: “{current.stuckText}”. {agent} is on it.
          </p>
        ) : null}
      </div>
      {current.question === null ? (
        <p className="mt-0.5 mb-0 ml-[34px] text-small [overflow-wrap:anywhere] text-dim @max-[479px]/wt:ml-0">
          Next · <b className="font-medium text-prose">{nextWords(view, current)}</b>
        </p>
      ) : (
        <StepQuestionForm
          step={current}
          form={form}
          onChange={onFormChange}
          onSubmit={onSubmit}
          disabled={locked}
        />
      )}
    </div>
  );
};

const phoneButton =
  'min-h-[34px] @max-[479px]/wt:order-2 @max-[479px]/wt:min-h-11 @max-[479px]/wt:px-2';

const DoneButton = ({
  view,
  current,
  gate,
  answer,
  onPress,
  onAnswer,
}: {
  readonly view: WalkthroughView;
  readonly current: Step;
  readonly gate: Gate;
  readonly answer: StepAnswer | null;
  readonly onPress: (kind: 'done') => void;
  readonly onAnswer: (answer: StepAnswer) => void;
}): ReactElement => {
  const asking = current.question !== null;
  return withTip(
    gate,
    <Button
      aria-disabled={gate.locked || (asking && answer === null) ? true : undefined}
      onClick={gate.run(() => {
        if (!asking) {
          onPress('done');
        } else if (answer !== null) {
          onAnswer(answer);
        }
      })}
      className="min-h-[34px] @max-[479px]/wt:order-first @max-[479px]/wt:col-span-full @max-[479px]/wt:min-h-[46px]"
    >
      {asking ? (
        'Submit answer'
      ) : (
        <>
          <Icon name="check" size={13} strokeWidth={2} /> {doneLabel(view, current)}
        </>
      )}
    </Button>,
    null,
  );
};

interface ActionBarProps {
  readonly view: WalkthroughView;
  readonly current: Step | undefined;
  readonly gate: Gate;
  readonly hint: string;
  readonly answer: StepAnswer | null;
  readonly onPress: (kind: 'done' | 'skip' | 'back') => void;
  readonly onAnswer: (answer: StepAnswer) => void;
  readonly onStuck: () => void;
}

const ActionBar = ({
  view,
  current,
  gate,
  hint,
  answer,
  onPress,
  onAnswer,
  onStuck,
}: ActionBarProps): ReactElement => {
  const canBack = current !== undefined && hasStepBefore(view, current);
  return (
    <div
      className={cx(
        'mt-3.5 flex flex-wrap items-center gap-2 border-t border-line px-3 py-2.5',
        '@max-[479px]/wt:grid @max-[479px]/wt:grid-cols-3',
      )}
    >
      {withTip(
        gate,
        <Button
          variant="ghost"
          aria-disabled={gate.locked || !canBack ? true : undefined}
          onClick={gate.run(() => canBack && onPress('back'))}
          className="order-0 min-h-[34px] @max-[479px]/wt:order-1 @max-[479px]/wt:min-h-11 @max-[479px]/wt:px-2"
        >
          <Icon name="left" size={13} /> Back
        </Button>,
        !gate.locked && !canBack ? 'This is the first step.' : null,
      )}
      <span
        aria-live="polite"
        className="order-1 min-w-0 flex-[1_1_14ch] text-small text-dim @max-[479px]/wt:order-5 @max-[479px]/wt:col-span-full"
      >
        {hint}
      </span>
      {current === undefined ? null : (
        <span className="order-2 ml-auto flex flex-wrap items-center gap-2 @max-[479px]/wt:contents">
          {withTip(
            gate,
            <Button
              variant="secondary"
              aria-disabled={gate.locked ? true : undefined}
              onClick={gate.run(onStuck)}
              className={phoneButton}
            >
              <span aria-hidden="true">?</span> Stuck
            </Button>,
            null,
          )}
          {withTip(
            gate,
            <Button
              variant="secondary"
              aria-disabled={gate.locked ? true : undefined}
              onClick={gate.run(() => onPress('skip'))}
              className={phoneButton}
            >
              <span aria-hidden="true">↷</span> Skip
            </Button>,
            null,
          )}
          <DoneButton
            view={view}
            current={current}
            gate={gate}
            answer={answer}
            onPress={onPress}
            onAnswer={onAnswer}
          />
        </span>
      )}
    </div>
  );
};

interface StepFocus {
  readonly heading: RefObject<HTMLHeadingElement | null>;
  readonly card: RefObject<HTMLElement | null>;
  readonly announcement: string;
}

const useStepFocus = (view: WalkthroughView, current: Step | undefined): StepFocus => {
  const heading = useRef<HTMLHeadingElement>(null);
  const card = useRef<HTMLElement>(null);
  const [announcement, setAnnouncement] = useState('');
  const shownKey = useRef(current?.key);
  useEffect(() => {
    if (shownKey.current === current?.key) {
      return;
    }
    shownKey.current = current?.key;
    if (current === undefined) {
      return;
    }
    setAnnouncement(`${counterWords(view, current)}: ${current.title}`);
    const active = document.activeElement;
    if (active === null || active === document.body || card.current?.contains(active) === true) {
      heading.current?.focus();
    }
  }, [current, view]);
  return { heading, card, announcement };
};

const useStepForm = (
  currentKey: string | undefined,
): { form: QuestionFormState; setForm: (next: QuestionFormState) => void } => {
  const [form, setForm] = useState(emptyQuestionForm);
  const [formStep, setFormStep] = useState(currentKey);
  if (formStep !== currentKey) {
    setFormStep(currentKey);
    setForm(emptyQuestionForm);
  }
  return { form, setForm };
};

export const WalkthroughCard = ({
  view,
  current,
  waitingStep,
  lock,
  stuckKey,
  stuckBeforeSend,
  latestPress,
  pending,
  problem,
  retrying,
  retryProblem,
  onPress,
  onAnswer,
  onStuck,
  onRetry,
  onOpenStep,
}: WalkthroughCardProps): ReactElement => {
  const waiting = view.waiting && current === undefined;
  const locked = lock !== null;
  const { form, setForm } = useStepForm(current?.key);
  const answer = answerOf(form);
  const { heading, card, announcement } = useStepFocus(view, current);
  const gate: Gate = {
    locked,
    lockReason: lock?.kind === 'retired' ? WALKTHROUGH_RETIRED_MESSAGE : null,
    run: (action) => (): void => {
      if (!locked && !pending) {
        action();
      }
    },
  };
  const hint = hintOf({
    view,
    step: current,
    stuckBeforeSend,
    waiting,
    press: latestPress,
    need: questionNeed(form),
  });
  const stuck = current !== undefined && (stuckKey === current.key || current.state === 'stuck');

  return (
    <section
      ref={card}
      role="group"
      aria-label={`Walkthrough: ${view.title}`}
      className={cx(
        'ml-6 grid min-w-0 rounded-control border @max-[639px]/wt:ml-0',
        locked ? 'border-line bg-transparent' : 'border-acc-hair bg-surface',
      )}
    >
      <CardHead
        view={view}
        shown={current ?? waitingStep}
        quiet={locked}
        live={current !== undefined}
      />
      <StepStations
        view={view}
        stuckKey={stuckKey}
        waitingKey={waiting ? (waitingStep?.key ?? null) : null}
        onOpenStep={onOpenStep}
      />
      <LockNotices lock={lock} current={current} agent={view.agentName} />
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {current === undefined ? null : (
        <StepSection
          view={view}
          current={current}
          quiet={locked}
          stuck={stuck}
          stuckBeforeSend={stuckBeforeSend}
          headingRef={heading}
          form={form}
          onFormChange={setForm}
          onSubmit={gate.run(() => answer !== null && onAnswer(answer))}
          locked={locked}
        />
      )}
      {latestPress === undefined ? null : (
        <PressPanel
          press={latestPress}
          agent={view.agentName}
          waitingStep={waitingStep}
          waiting={waiting}
          onRetry={() => onRetry(latestPress.id)}
          retrying={retrying}
          retryProblem={retryProblem}
        />
      )}
      {problem === null ? null : (
        <p role="alert" className="mx-4 mt-3 mb-0 text-small text-warn">
          {problem}
        </p>
      )}
      <ActionBar
        view={view}
        current={current}
        gate={gate}
        hint={hint}
        answer={answer}
        onPress={onPress}
        onAnswer={onAnswer}
        onStuck={onStuck}
      />
    </section>
  );
};
