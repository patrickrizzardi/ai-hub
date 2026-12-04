import type { DependencyGate, TaskTodoView, TaskView } from '@shared/validation/Board';
import type { DragEvent, KeyboardEvent, ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { cx } from '@/lib/cx';
import { isWaiting } from '@/lib/cards';

import type { CardIndex } from '../logic/model';
import {
  cardNumber,
  isReady,
  openDependencies,
  stepsProgress,
  triggerKindWord,
  triggerText,
  unlockCount,
} from '../logic/model';
import { reasonPreview } from '../logic/reasonPreview';
import { sinceLabel } from '../logic/time';
import { AgentMark } from './Atoms';
import { BoardIcon } from './BoardIcon';

/** The plan a card sits in, as its chip names it. */
interface PlanOnCard {
  readonly id: number;
  readonly title: string;
}

/** How a card relates to the card that is open: it is the card, upstream of it, downstream, or out of its chain. */
export type ChainRole = 'self' | 'up' | 'down' | 'dim' | null;

export interface CardProps {
  readonly task: TaskView;
  readonly tasks: ReadonlyArray<TaskView>;
  readonly cards: CardIndex;
  readonly steps: ReadonlyArray<TaskTodoView>;
  readonly gate: DependencyGate;
  readonly plan: PlanOnCard | null;
  readonly selected: boolean;
  readonly chain: ChainRole;
  /** The card just changed under the user's hand: it flashes green once. */
  readonly fresh: boolean;
  readonly draggable: boolean;
  readonly onOpen: (id: number) => void;
  readonly onDragStart?: (id: number, event: DragEvent) => void;
  readonly onDragEnd?: () => void;
}

const edgeSelf = 'shadow-[inset_0_0_0_1.5px_var(--color-acc)]';
const edgeChain = 'shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-acc)_45%,transparent)]';
const edgeWaiting =
  'shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-warn)_55%,transparent),0_0_0_3px_color-mix(in_srgb,var(--color-warn)_12%,transparent)]';
const edgeQuiet = 'shadow-[inset_0_0_0_1px_var(--color-line)]';

/** The card's edge: the open card's cyan ring wins, then its chain's, then a wait's amber glow. */
const ringOf = (selected: boolean, chain: ChainRole, waiting: boolean): string => {
  if (selected || chain === 'self') {
    return edgeSelf;
  }
  if (chain === 'up' || chain === 'down') {
    return edgeChain;
  }
  return waiting ? edgeWaiting : edgeQuiet;
};

const chip =
  'inline-flex items-center gap-[3px] rounded-[2px] px-[5px] py-[3px] font-mono leading-none';

/** What a card says about why it sits where it does: the wait, the block, or the trigger. */
const StateLine = ({ task }: { readonly task: TaskView }): ReactElement | null => {
  if (isWaiting(task)) {
    return (
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-[7px] gap-y-0.5 text-small leading-[1.4] text-fg">
        <BoardIcon name="hand" size={14} className="text-warn" />
        <b className="text-micro font-semibold tracking-[0.06em] text-warn uppercase">
          Waiting on you · {sinceLabel(task.statusChangedAt)}
        </b>
        <span className="col-start-2 line-clamp-3">{reasonPreview(task.blockedReason)}</span>
      </div>
    );
  }
  if (task.status === 'blocked') {
    return (
      <div className="line-clamp-3 border-l-2 border-st-blocked py-px pl-2 text-small leading-[1.4] text-dim">
        <b className="font-medium text-fg">A lead</b> unblocks · {reasonPreview(task.blockedReason)}
      </div>
    );
  }
  if (task.status === 'parked' && task.triggerKind !== null) {
    return (
      <div className="grid gap-[3px] rounded-[2px] bg-surface-2 px-2 py-1.5 text-small leading-[1.4] text-dim">
        <span className="font-mono text-[10px] leading-none font-medium tracking-[0.06em] text-st-parked uppercase">
          Trigger · {triggerKindWord(task.triggerKind)}
        </span>
        {triggerText(task)}
      </div>
    );
  }
  return null;
};

const Steps = ({ steps }: { readonly steps: ReadonlyArray<TaskTodoView> }): ReactElement | null => {
  if (steps.length === 0) {
    return null;
  }
  const { done, total, current } = stepsProgress(steps);
  return (
    <>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 font-mono text-micro leading-none font-medium text-dim">
        <span>
          {done}/{total} steps
        </span>
        <span className="h-1 overflow-hidden rounded-[2px] bg-hover" aria-hidden="true">
          <i
            className="block h-full bg-acc transition-[width] duration-500"
            style={{ width: `${(done / total) * 100}%` }}
          />
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-small leading-[1.4] text-dim">
        {current === null ? (
          <>
            <Icon name="check" size={11} className="text-ok" />
            <span>All steps done</span>
          </>
        ) : (
          <>
            <span
              aria-hidden="true"
              className="size-[9px] flex-none animate-spinner rounded-round border-[1.6px] border-acc border-r-transparent"
            />
            <span className="overflow-hidden text-ellipsis whitespace-nowrap">{current.text}</span>
          </>
        )}
      </div>
    </>
  );
};

/** The row over the title: the number, and what is notable about the card. */
const CardChips = ({
  task,
  cards,
  gate,
  plan,
}: {
  readonly task: TaskView;
  readonly cards: CardIndex;
  readonly gate: DependencyGate;
  readonly plan: PlanOnCard | null;
}): ReactElement => (
  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
    <ItemId id={task.id} />
    {task.triggerFiredAt === null ? null : (
      <span
        className={cx(
          chip,
          'bg-acc-soft text-[10px] font-semibold tracking-[0.04em] text-acc uppercase',
        )}
      >
        <BoardIcon name="bolt" size={10} />
        fired
      </span>
    )}
    {isReady(task, cards, gate) ? (
      <span
        className={cx(
          chip,
          'bg-[color-mix(in_srgb,var(--color-ok)_13%,transparent)] text-[10px] font-semibold tracking-[0.05em] text-ok uppercase',
        )}
      >
        Ready
      </span>
    ) : null}
    {task.dependencyFlag ? (
      <span
        title="A dependency moved back after this card started"
        className={cx(
          chip,
          'bg-warn-soft text-[10px] font-semibold tracking-[0.04em] text-warn uppercase',
        )}
      >
        <BoardIcon name="undo" size={10} />
        dependency reopened
      </span>
    ) : null}
    {plan === null ? null : (
      <span className="ml-auto min-w-0 truncate font-mono text-micro leading-none font-medium text-dim">
        {`plan #${plan.id} · ${plan.title}`}
      </span>
    )}
  </div>
);

/** The row under the card: who has it, what it is past, what it unlocks, and which fields are filled. */
const CardMeta = ({
  task,
  tasks,
  cards,
}: {
  readonly task: TaskView;
  readonly tasks: ReadonlyArray<TaskView>;
  readonly cards: CardIndex;
}): ReactElement => {
  const finished = task.dependsOn.filter((id) => cards.get(id)?.status === 'done');
  const unlocks = unlockCount(task, tasks);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-auto min-w-0">
        <AgentMark name={task.assignedAgent?.name ?? null} />
      </span>
      {finished.map((id) => (
        <span
          key={id}
          title={`${cardNumber(id)} is done`}
          className={cx(chip, 'bg-surface-2 text-[10.5px] font-medium text-ok')}
        >
          <Icon name="check" size={11} />
          {cardNumber(id)}
        </span>
      ))}
      {unlocks === 0 ? null : (
        <span
          title="Cards waiting on this one"
          className={cx(chip, 'bg-surface-2 text-[10.5px] font-medium text-acc')}
        >
          unlocks {unlocks}
        </span>
      )}
      {task.exitTest === null && task.links.length === 0 && task.notes === '' ? null : (
        <span className="inline-flex gap-1 text-faint" title="Exit test, links, notes">
          {task.exitTest === null ? null : <BoardIcon name="flag" size={12} />}
          {task.links.length === 0 ? null : <BoardIcon name="link" size={12} />}
          {task.notes === '' ? null : <BoardIcon name="note" size={12} />}
        </span>
      )}
    </div>
  );
};

/** One card on the board: the unit that drags, opens the panel and shows its place in a chain. */
export const Card = ({
  task,
  tasks,
  cards,
  steps,
  gate,
  plan,
  selected,
  chain,
  fresh,
  draggable,
  onOpen,
  onDragStart,
  onDragEnd,
}: CardProps): ReactElement => {
  const open = openDependencies(task, cards, gate);
  const waiting = isWaiting(task);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen(task.id);
    }
  };
  return (
    <article
      role="button"
      tabIndex={0}
      aria-current={selected ? 'true' : undefined}
      data-card={task.id}
      data-status={task.status}
      draggable={draggable}
      onClick={() => onOpen(task.id)}
      onKeyDown={onKeyDown}
      onDragStart={(event) => {
        event.dataTransfer.setData('text/plain', String(task.id));
        event.dataTransfer.effectAllowed = 'move';
        onDragStart?.(task.id, event);
      }}
      onDragEnd={onDragEnd}
      className={cx(
        // one column that may shrink below its content, so a long word wraps and a chip row wraps
        'relative grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[7px] rounded-control px-[11px] py-2.5 text-left [overflow-wrap:anywhere]',
        waiting
          ? 'bg-[linear-gradient(var(--color-warn-soft),var(--color-warn-soft)),var(--color-surface)]'
          : 'bg-surface hover:bg-hover',
        ringOf(selected, chain, waiting),
        draggable ? 'cursor-grab' : 'cursor-pointer',
        chain === 'dim' && (waiting ? 'opacity-75' : 'opacity-40'),
        fresh && 'animate-card-fresh',
      )}
    >
      <CardChips task={task} cards={cards} gate={gate} plan={plan} />
      <div
        className={cx(
          'text-ui leading-[1.35] font-medium',
          task.status === 'cancelled' && 'text-faint line-through',
          task.status === 'done' && 'text-dim',
        )}
      >
        {task.title}
      </div>
      <StateLine task={task} />
      {open.length === 0 ? null : (
        <div className="flex items-start gap-1.5 text-small leading-[1.4] text-dim">
          <BoardIcon name="lock" className="mt-0.5 text-warn" />
          <span>
            Blocked by{' '}
            {open.map((dependency, index) => (
              <span key={dependency.id}>
                {index > 0 ? ', ' : ''}
                <b className="font-mono text-meta font-medium text-warn">
                  {cardNumber(dependency.id)}
                </b>{' '}
                {dependency.title}
              </span>
            ))}
          </span>
        </div>
      )}
      {task.status === 'inProgress' ? <Steps steps={steps} /> : null}
      <CardMeta task={task} tasks={tasks} cards={cards} />
    </article>
  );
};
