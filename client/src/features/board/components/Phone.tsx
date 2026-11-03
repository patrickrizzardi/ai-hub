import type { TaskView } from '@shared/validation/Board';
import type { ReactElement, ReactNode } from 'react';
import { Fragment } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';
import { isWaiting, statusLabels } from '@/lib/cards';

import type { GroupKey, Lane } from '../logic/model';
import { columnsOf, groups } from '../logic/model';
import { StatusDot, statusStyle } from './Atoms';
import { BoardCard } from './BoardContext';

interface PhoneListProps {
  readonly lanes: ReadonlyArray<{
    readonly lane: Lane;
    readonly title: string | null;
    readonly noProject: boolean;
  }>;
  readonly allTasks: ReadonlyArray<TaskView>;
  readonly groupKey: GroupKey;
  readonly onGroup: (key: GroupKey) => void;
  readonly banner: ReactNode;
  readonly onNewCard: () => void;
  readonly onOpenClosed: () => void;
}

/**
 * One group's cards at a time, chosen from a row of tabs, with a New card button over the list: the
 * board on a phone, and a project's board in the project page's narrow column. The global board
 * passes one lane per project; a project's board passes one lane with no title.
 */
export const PhoneList = ({
  lanes,
  allTasks,
  groupKey,
  onGroup,
  banner,
  onNewCard,
  onOpenClosed,
}: PhoneListProps): ReactElement => {
  const heads = columnsOf(allTasks);
  return (
    <div className="relative min-h-0 flex-1">
      <div className="flex h-full flex-col gap-2 overflow-auto px-3 pt-2.5 pb-24 [&>*]:shrink-0">
        {banner}
        <div
          className="flex gap-1.5 overflow-x-auto pb-0.5"
          role="group"
          aria-label="Column groups"
        >
          {groups.map((group) => {
            const column = heads.find((held) => held.group.key === group.key);
            const waiting = allTasks.some(
              (task) => isWaiting(task) && group.statuses.includes(task.status),
            );
            return (
              <button
                key={group.key}
                type="button"
                aria-pressed={group.key === groupKey}
                onClick={() => onGroup(group.key)}
                className={cx(
                  'flex flex-none items-center gap-1.5 rounded-[16px] px-[11px] py-[7px] text-label leading-none ring-1 ring-line ring-inset',
                  group.key === groupKey ? 'bg-fg text-bg' : 'bg-surface text-dim',
                )}
              >
                {group.label}
                <span className="font-mono text-micro opacity-70">{column?.count ?? 0}</span>
                {waiting ? (
                  <span aria-hidden="true" className="size-1.5 rounded-round bg-warn" />
                ) : null}
              </button>
            );
          })}
        </div>
        {groupKey === 'closed' ? (
          <button
            type="button"
            onClick={onOpenClosed}
            className="rounded-control bg-surface px-3 py-2 text-left text-label text-acc ring-1 ring-line ring-inset"
          >
            Closed list: search, filter and open
          </button>
        ) : null}
        {lanes.map(({ lane, title, noProject }) => {
          const column = columnsOf(lane.cards).find((held) => held.group.key === groupKey);
          const shown = (column?.byStatus ?? []).filter((part) => part.cards.length > 0);
          if (shown.length === 0 && lanes.length > 1) {
            return null;
          }
          return (
            <Fragment key={lane.projectId ?? 'none'}>
              {title === null ? null : (
                <div
                  className={cx('px-0.5 pt-1.5 text-label font-semibold', noProject && 'text-warn')}
                >
                  {title}
                </div>
              )}
              {shown.map(({ status, cards }) => (
                <Fragment key={status}>
                  <div
                    style={statusStyle(status)}
                    className="flex items-center gap-1.5 px-0.5 pt-1 pb-px font-mono text-[10.5px] leading-none font-medium tracking-[0.06em] text-(--c) uppercase"
                  >
                    <StatusDot status={status} />
                    {statusLabels[status]} <span className="text-faint">{cards.length}</span>
                  </div>
                  {cards.map((task) => (
                    <BoardCard key={task.id} task={task} />
                  ))}
                </Fragment>
              ))}
            </Fragment>
          );
        })}
        {allTasks.every(
          (task) => !groups.find((g) => g.key === groupKey)?.statuses.includes(task.status),
        ) ? (
          <p className="m-0 p-1 text-small text-faint">Nothing in this group.</p>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onNewCard}
        className="absolute right-4 bottom-6 flex items-center gap-[7px] rounded-[22px] bg-acc px-[15px] py-2.5 text-ui font-semibold text-on-acc shadow-[0_8px_20px_rgba(0,0,0,0.5)]"
      >
        <Icon name="plus" size={15} />
        New card
      </button>
    </div>
  );
};

/**
 * The bottom sheet the list board shows the open card in, over the board: the same panel as the
 * desktop's side panel. In the project page's column (`column`) the card's sheet rises higher and has
 * no grab handle, as the approved project page draws it.
 */
export const Sheet = ({
  label,
  short = false,
  column = false,
  children,
  onDismiss,
}: {
  readonly label: string;
  readonly short?: boolean;
  readonly column?: boolean;
  readonly children: ReactNode;
  readonly onDismiss: () => void;
}): ReactElement => {
  const tall = !short;
  return (
    <>
      <div aria-hidden="true" onClick={onDismiss} className="absolute inset-0 z-10 bg-scrim" />
      <section
        role="dialog"
        aria-label={label}
        className={cx(
          'absolute right-0 bottom-0 left-0 z-20 grid content-start gap-3.5 overflow-auto rounded-t-sheet bg-surface px-4 pt-2 pb-[30px] shadow-[0_-10px_30px_rgba(0,0,0,0.5)]',
          short && 'max-h-[72%]',
          tall && (column ? 'top-12' : 'top-24'),
        )}
      >
        {tall && column ? null : (
          <div
            aria-hidden="true"
            className="mx-auto mt-0.5 mb-1 h-1 w-[38px] rounded-[2px] bg-hover"
          />
        )}
        {children}
      </section>
    </>
  );
};
