import type { TaskEventView, TaskTodoView, TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { statusLabels } from '@/lib/cards';
import { cardNumber, chainOf, runsInParallel, stepsProgress } from '../logic/model';
import { historyTimeLabel } from '../logic/time';
import { Hint, SectionLabel, StatusPill } from './Atoms';

const stepMark = (doing: boolean, done: boolean): string => {
  if (doing) {
    return 'now';
  }
  return done ? '✓' : '';
};

/** The worker's own checklist on the card. Read-only: the worker ticks it, and it updates live. */
export const WorkerSteps = ({
  steps,
}: {
  readonly steps: ReadonlyArray<TaskTodoView>;
}): ReactElement | null => {
  if (steps.length === 0) {
    return null;
  }
  const { done, total } = stepsProgress(steps);
  const doingId = steps.find((step) => !step.done)?.id;
  return (
    <div className="grid gap-1.5">
      <SectionLabel
        aside={
          <span className="inline-flex items-center gap-[5px] text-acc">
            <span aria-hidden="true" className="size-1.5 animate-pulse-dot rounded-round bg-acc" />
            live · {done}/{total}
          </span>
        }
      >
        Worker steps
      </SectionLabel>
      <ol aria-label="Worker steps" className="m-0 grid list-none gap-0.5 p-0">
        {steps.map((step) => {
          const doing = step.id === doingId;
          const mark = stepMark(doing, step.done);
          return (
            <li
              key={step.id}
              aria-current={doing ? 'step' : undefined}
              className={cx(
                'grid grid-cols-[18px_1fr_auto] items-start gap-2 rounded-[2px] px-2 py-1.5 text-label leading-[1.4]',
                step.done && 'text-dim',
                doing && 'bg-acc-soft',
              )}
            >
              <span
                aria-hidden="true"
                className={cx(
                  'mt-px grid size-[15px] place-items-center rounded-control',
                  step.done
                    ? 'bg-ok text-on-acc'
                    : cx('ring-[1.5px] ring-inset', doing ? 'ring-acc' : 'ring-faint'),
                )}
              >
                {step.done ? <Icon name="check" size={11} /> : null}
              </span>
              <span className={step.done ? 'line-through decoration-faint' : undefined}>
                {step.text}
              </span>
              <span
                className={cx(
                  'font-mono text-[10.5px] leading-normal font-medium',
                  doing ? 'text-acc' : 'text-faint',
                )}
              >
                {mark}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
};

const ChainRow = ({
  task,
  onOpen,
}: {
  readonly task: TaskView;
  readonly onOpen: (id: number) => void;
}): ReactElement => (
  <button
    type="button"
    onClick={() => onOpen(task.id)}
    className="flex min-w-0 items-center gap-[7px] rounded-[2px] bg-surface-2 px-2 py-1.5 text-left text-label leading-[1.4] hover:bg-hover"
  >
    <StatusPill status={task.status} />
    <span className="font-mono text-micro leading-none font-medium text-faint">
      {cardNumber(task.id)}
    </span>
    <span className="overflow-hidden text-ellipsis whitespace-nowrap">{task.title}</span>
  </button>
);

/** What the card waits on, what it unlocks, and what can run alongside it. */
export const ChainBox = ({
  task,
  tasks,
  onOpen,
}: {
  readonly task: TaskView;
  readonly tasks: ReadonlyArray<TaskView>;
  readonly onOpen: (id: number) => void;
}): ReactElement => {
  const { up, down } = chainOf(task.id, tasks);
  const directUp = tasks.filter((card) => task.dependsOn.includes(card.id));
  const directDown = tasks.filter((card) => card.dependsOn.includes(task.id));
  const parallel = runsInParallel(task.id, tasks);
  if (up.size === 0 && down.size === 0) {
    return (
      <div className="grid gap-2">
        <SectionLabel>Sequence</SectionLabel>
        <Hint>No links. This card can run in parallel with anything.</Hint>
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      <SectionLabel>Sequence</SectionLabel>
      <div className="grid gap-1">
        <small className="text-meta text-faint">Waits on</small>
        {directUp.length === 0 ? (
          <Hint>Nothing. It can start any time.</Hint>
        ) : (
          directUp.map((card) => <ChainRow key={card.id} task={card} onOpen={onOpen} />)
        )}
      </div>
      <div className="grid gap-1">
        <small className="text-meta text-faint">Then unlocks</small>
        {directDown.length === 0 ? (
          <Hint>Nothing waits on it.</Hint>
        ) : (
          directDown.map((card) => <ChainRow key={card.id} task={card} onOpen={onOpen} />)
        )}
      </div>
      {parallel.length === 0 ? null : (
        <div className="grid gap-1">
          <small className="text-meta text-faint">Can run in parallel with</small>
          {parallel.map((card) => (
            <ChainRow key={card.id} task={card} onOpen={onOpen} />
          ))}
        </div>
      )}
    </div>
  );
};

// A line with the same status on both sides moved nothing: it is a note (checks or risk changed,
// checks started again on a card already in Needs review).
const historyLine = (event: TaskEventView): string => {
  const who = event.actorName ?? 'An agent';
  if (event.fromStatus === event.toStatus) return `${who} noted: ${event.note ?? ''}`;
  const move =
    event.fromStatus === null
      ? `${who} created it in ${statusLabels[event.toStatus]}`
      : `${who} moved it (${statusLabels[event.fromStatus]} → ${statusLabels[event.toStatus]})`;
  return event.note === null ? move : `${move}: ${event.note}`;
};

/** The card's history, newest first. */
export const History = ({
  events,
}: {
  readonly events: ReadonlyArray<TaskEventView> | undefined;
}): ReactElement => (
  <div className="grid gap-1.5">
    <SectionLabel>Card history</SectionLabel>
    <ul className="m-0 grid list-none gap-1.5 p-0 text-small leading-[1.4] text-dim">
      {[...(events ?? [])].reverse().map((event) => (
        <li key={event.id} className="flex gap-2">
          <span className="w-11 flex-none font-mono text-micro text-faint">
            {historyTimeLabel(event.at)}
          </span>
          <span>{historyLine(event)}</span>
        </li>
      ))}
    </ul>
  </div>
);
