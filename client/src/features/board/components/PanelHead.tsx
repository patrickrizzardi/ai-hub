import type { TaskStatus, TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { ItemId } from '@/components/ui/ItemId';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import { isWaiting, statusLabels } from '@/lib/cards';

import type { CardActions } from '../useCardActions';
import type { CardIndex } from '../logic/model';
import { cardNumber, groups, nextStep, openDependencies } from '../logic/model';
import { checkBoardTitle } from '../logic/title';
import type { BoardData } from './BoardContext';
import { StatusDot, StatusPill, statusStyle } from './Atoms';
import { BoardIcon } from './BoardIcon';
import { TextField } from './Controls';
import { Failure } from './Failure';

const menuHint = (
  status: TaskStatus,
  task: TaskView,
  waitingOn: ReadonlyArray<TaskView>,
): string | null => {
  if (status === task.status) {
    return 'current';
  }
  if (status === 'inProgress' && waitingOn.length > 0) {
    return `waits on ${waitingOn.map((card) => cardNumber(card.id)).join(', ')}`;
  }
  if (status === 'blocked') {
    return 'asks why';
  }
  return status === 'parked' ? 'asks for a trigger' : null;
};

/** Every status, grouped as the columns are; the current one is marked, Blocked and Parked say they ask first. */
const StatusMenu = ({
  task,
  waitingOn,
  onPick,
}: {
  readonly task: TaskView;
  readonly waitingOn: ReadonlyArray<TaskView>;
  readonly onPick: (to: TaskStatus) => void;
}): ReactElement => (
  <div
    role="menu"
    aria-label="Change status"
    className="grid gap-px rounded-control bg-bg p-1.5 shadow-[inset_0_0_0_1px_var(--color-line-strong),0_12px_28px_rgba(0,0,0,0.5)]"
  >
    {groups.map((group) => (
      <div key={group.key} className="grid gap-px">
        <div className="px-2 pt-2 pb-1 font-mono text-[10px] leading-none font-medium tracking-[0.08em] text-faint uppercase first:pt-1">
          {group.label}
        </div>
        {group.statuses.map((status) => {
          const hint = menuHint(status, task, waitingOn);
          const current = status === task.status;
          return (
            <button
              key={status}
              type="button"
              role="menuitem"
              aria-disabled={current ? 'true' : undefined}
              style={statusStyle(status)}
              onClick={current ? undefined : () => onPick(status)}
              className={cx(
                'grid grid-cols-[auto_1fr_auto] items-center gap-2 rounded-[2px] px-2 py-[7px] text-left text-label leading-none',
                current ? 'cursor-default text-faint' : 'hover:bg-hover',
              )}
            >
              <StatusDot status={status} />
              <span>{statusLabels[status]}</span>
              {hint === null ? (
                <span />
              ) : (
                <small
                  className={cx(
                    'font-mono text-[10.5px] font-medium',
                    hint.startsWith('waits') ? 'text-warn' : 'text-faint',
                  )}
                >
                  {hint}
                </small>
              )}
            </button>
          );
        })}
      </div>
    ))}
  </div>
);

const Title = ({
  task,
  data,
  actions,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly actions: CardActions;
}): ReactElement => {
  const [draft, setDraft] = useState(task.title);
  const [invalid, setInvalid] = useState<string | null>(null);
  const editing = actions.edit?.key === 'title';
  const save = async (): Promise<void> => {
    const checked = checkBoardTitle(draft);
    if (!checked.valid) {
      setInvalid(checked.message);
      return;
    }
    const { title } = checked;
    if (title === task.title) {
      actions.closeEdit();
      return;
    }
    if (await actions.patch('title', { title }, actions.edit?.base)) {
      actions.closeEdit();
    }
  };
  if (!editing) {
    return (
      <button
        type="button"
        title="Click to rename"
        onClick={() => {
          setDraft(task.title);
          setInvalid(null);
          actions.openEdit('title');
        }}
        className="-mx-1.5 cursor-text rounded-control px-1.5 py-0.5 text-left text-[17px] leading-[1.3] font-semibold hover:bg-surface-2"
      >
        {task.title}
      </button>
    );
  }
  return (
    <div className="grid gap-1.5 py-0.5">
      <div className="flex items-center gap-1.5">
        <TextField
          aria-label="Card title"
          value={draft}
          autoFocus
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              inBackground(save());
            } else if (event.key === 'Escape') {
              actions.closeEdit();
            }
          }}
          className="flex-1 text-[15px] font-semibold"
        />
        <Button size="sm" onClick={() => void save()}>
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={actions.closeEdit}>
          Cancel
        </Button>
      </div>
      {invalid === null ? null : (
        <span role="alert" className="text-meta text-crit">
          {invalid}
        </span>
      )}
      <Failure scope="title" task={task} data={data} actions={actions} now={task.title} />
    </div>
  );
};

/** The top of the panel: the status control with its menu and next step, the title, and a reopened warning. */
export const PanelHead = ({
  task,
  data,
  actions,
  menuOpen,
  onMenu,
  onPick,
  cards,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly actions: CardActions;
  readonly menuOpen: boolean;
  readonly onMenu: (open: boolean) => void;
  readonly onPick: (to: TaskStatus) => void;
  readonly cards: CardIndex;
}): ReactElement => {
  const next = nextStep[task.status];
  const waitingOn = openDependencies(task, cards, data.gate);
  const locked = next.to === 'inProgress' && waitingOn.length > 0;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="Change status"
          aria-label={`Status ${statusLabels[task.status]}. Change status`}
          onClick={() => onMenu(!menuOpen)}
          className="inline-flex items-center gap-1 rounded-chip hover:brightness-125"
        >
          <StatusPill status={task.status} />
          <BoardIcon name="down" size={11} className="text-faint" />
        </button>
        <ItemId id={task.id} />
        {task.triggerFiredAt === null ? null : (
          <span className="inline-flex items-center gap-[3px] rounded-[2px] bg-acc-soft px-[5px] py-[3px] font-mono text-[10px] leading-none font-semibold tracking-[0.04em] text-acc uppercase">
            <BoardIcon name="bolt" size={10} />
            fired
          </span>
        )}
        <span className="flex-1" />
        {isWaiting(task) ? null : (
          <button
            type="button"
            disabled={actions.busy}
            onClick={() => void actions.move(next.to)}
            className="inline-flex items-center gap-[5px] rounded-control bg-hover px-[9px] py-1 text-small leading-[1.4] font-medium text-fg hover:ring-1 hover:ring-line-strong hover:ring-inset disabled:opacity-40"
          >
            <BoardIcon name={locked ? 'lock' : 'arrow'} size={12} />
            {next.label}
          </button>
        )}
      </div>
      {menuOpen ? <StatusMenu task={task} waitingOn={waitingOn} onPick={onPick} /> : null}
      <Failure scope="move" task={task} data={data} actions={actions} />
      <Title task={task} data={data} actions={actions} />
    </div>
  );
};
