import type { TaskStatus, TaskView } from '@shared/validation/Board';
import type { ReactElement, ReactNode } from 'react';
import { Fragment, useState } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ColumnCards, Group, GroupKey, Lane } from '../logic/model';
import { statusLabels } from '@/lib/cards';
import { closedCounts, columnsOf } from '../logic/model';
import { StatusDot, statusStyle } from './Atoms';
import { BoardCard, useBoardUi } from './BoardContext';
import { LinkOverlay } from './LinkOverlay';

/** One drop target of a grouped column: dropping a card here moves it to this status. */
const DropZone = ({
  status,
  current,
  onDropTo,
}: {
  readonly status: TaskStatus;
  readonly current: boolean;
  readonly onDropTo: (status: TaskStatus) => void;
}): ReactElement => {
  const [over, setOver] = useState(false);
  return (
    <div
      role="group"
      aria-label={`Move to ${statusLabels[status]}`}
      style={statusStyle(status)}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        onDropTo(status);
      }}
      className={cx(
        'grid flex-1 place-items-center content-center gap-1.5 rounded-control font-mono text-micro leading-none font-medium tracking-[0.06em] text-(--c) uppercase backdrop-blur-[2px]',
        over
          ? 'bg-[color-mix(in_srgb,var(--c)_18%,var(--color-bg))] shadow-[inset_0_0_0_2px_var(--c)]'
          : 'bg-[color-mix(in_srgb,var(--color-bg)_82%,transparent)] shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--c)_40%,transparent)]',
        current && 'opacity-35',
      )}
    >
      <StatusDot status={status} />
      {statusLabels[status]}
    </div>
  );
};

/** The overlay a column grows while a card is dragged: one target per status in its group. */
const DropZones = ({
  group,
  draggingStatus,
  onDropTo,
}: {
  readonly group: Group;
  readonly draggingStatus: TaskStatus | null;
  readonly onDropTo: (status: TaskStatus) => void;
}): ReactElement | null =>
  draggingStatus === null ? null : (
    <div className="absolute inset-0 z-[4] flex flex-col gap-1 p-1">
      {group.statuses.map((status) => (
        <DropZone
          key={status}
          status={status}
          current={status === draggingStatus}
          onDropTo={onDropTo}
        />
      ))}
    </div>
  );

const SubHeading = ({
  status,
  count,
}: {
  readonly status: TaskStatus;
  readonly count: number;
}): ReactElement => (
  <div
    style={statusStyle(status)}
    className="flex items-center gap-1.5 px-0.5 pt-1 pb-px font-mono text-[10.5px] leading-none font-medium tracking-[0.06em] text-(--c) uppercase"
  >
    <StatusDot status={status} />
    {statusLabels[status]} <span className="text-faint">{count}</span>
  </div>
);

export interface ColumnsProps {
  /** One lane per project, then the No project lane: the desktop board is the global one. */
  readonly lanes: ReadonlyArray<{
    readonly lane: Lane;
    readonly title: string | null;
    readonly noProject: boolean;
  }>;
  /** The composer, drawn at the top of the first lane's column of this group. */
  readonly composerGroup: GroupKey | null;
  readonly composer: ReactNode;
  readonly allTasks: ReadonlyArray<TaskView>;
  readonly linksMode: 'all' | 'sel';
  readonly onCompose: (group: GroupKey) => void;
  readonly onOpenClosed: () => void;
  readonly onDropTo: (status: TaskStatus) => void;
}

const ColumnHeads = ({
  columns,
  onCompose,
}: {
  readonly columns: ReadonlyArray<ColumnCards>;
  readonly onCompose: (group: GroupKey) => void;
}): ReactElement => (
  <>
    {columns.map(({ group, count }) =>
      group.key === 'closed' ? (
        <div
          key={group.key}
          className="sticky top-0 z-[3] grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-[3px] bg-bg px-0.5 pt-0.5 pb-1.5"
        >
          <b className="text-ui font-semibold">Closed</b>
          <span />
          <small className="col-span-full text-micro text-faint">{group.hint}</small>
        </div>
      ) : (
        <div
          key={group.key}
          className="sticky top-0 z-[3] grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-[3px] bg-bg px-0.5 pt-0.5 pb-1.5"
        >
          <b className="flex items-center gap-1.5 text-ui font-semibold">
            {group.label}
            <span className="font-mono text-meta font-medium text-faint">{count}</span>
          </b>
          {group.key === 'backlog' || group.key === 'queued' ? (
            <button
              type="button"
              aria-label={`New card in ${group.label}`}
              onClick={() => onCompose(group.key)}
              className="grid size-[22px] place-items-center rounded-control text-dim hover:bg-surface-2 hover:text-fg"
            >
              <Icon name="plus" size={14} />
            </button>
          ) : (
            <span />
          )}
          <small className="col-span-full text-micro leading-[1.4] text-faint">{group.hint}</small>
        </div>
      ),
    )}
  </>
);

/** The desktop board: six columns, one band of them per lane, and the lines between linked cards. */
export const Columns = ({
  lanes,
  composerGroup,
  composer,
  allTasks,
  linksMode,
  onCompose,
  onOpenClosed,
  onDropTo,
}: ColumnsProps): ReactElement => {
  const ui = useBoardUi();
  const draggingStatus =
    ui.draggingId === null ? null : (ui.data.cards.get(ui.draggingId)?.status ?? null);
  const heads = columnsOf(allTasks);
  return (
    <div
      data-testid="columns"
      className="relative grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(5,minmax(0,1fr))_72px] content-start gap-2.5 overflow-auto"
    >
      <ColumnHeads columns={heads} onCompose={onCompose} />
      {lanes.map(({ lane, title, noProject }, laneIndex) => (
        <Fragment key={lane.projectId ?? 'none'}>
          {title === null ? null : (
            <div
              className={cx(
                'col-span-full flex items-center gap-2 px-0.5 pt-2 text-label font-semibold',
                noProject && 'text-warn',
              )}
            >
              {title}
              <span className="font-mono text-micro font-medium text-faint">
                {lane.cards.length} cards
              </span>
            </div>
          )}
          {columnsOf(lane.cards).map((column) => (
            <Cell
              key={column.group.key}
              column={column}
              cards={lane.cards}
              composer={laneIndex === 0 && composerGroup === column.group.key ? composer : null}
              draggingStatus={draggingStatus}
              onOpenClosed={onOpenClosed}
              onDropTo={onDropTo}
            />
          ))}
        </Fragment>
      ))}
      <LinkOverlay tasks={allTasks} selectedId={ui.selectedId} mode={linksMode} />
    </div>
  );
};

const Cell = ({
  column,
  cards,
  composer,
  draggingStatus,
  onOpenClosed,
  onDropTo,
}: {
  readonly column: ColumnCards;
  readonly cards: ReadonlyArray<TaskView>;
  readonly composer: ReactNode;
  readonly draggingStatus: TaskStatus | null;
  readonly onOpenClosed: () => void;
  readonly onDropTo: (status: TaskStatus) => void;
}): ReactElement => {
  const { group, byStatus, count } = column;
  const surface =
    'relative grid min-h-[120px] min-w-0 content-start gap-1.5 rounded-control bg-[color-mix(in_srgb,var(--color-surface)_40%,transparent)] p-1.5';
  if (group.key === 'closed') {
    const { done, cancelled } = closedCounts(cards);
    return (
      <div className={surface} data-group="closed">
        <button
          type="button"
          aria-label={`Closed cards: ${done} done, ${cancelled} cancelled. View`}
          onClick={onOpenClosed}
          className="grid justify-items-center gap-2 rounded-control pt-1.5 text-center text-micro text-faint hover:bg-hover"
        >
          <span className="font-mono text-[15px] leading-none font-semibold text-dim">{done}</span>
          <span>done</span>
          <span className="font-mono text-[15px] leading-none font-semibold text-dim">
            {cancelled}
          </span>
          <span>cancelled</span>
          <span className="mt-1 font-mono text-[10.5px] leading-none font-medium text-acc">
            View
          </span>
        </button>
        <DropZones group={group} draggingStatus={draggingStatus} onDropTo={onDropTo} />
      </div>
    );
  }
  return (
    <section aria-label={group.label} className={surface} data-group={group.key}>
      {composer}
      {byStatus.map(({ status, cards: statusCards }) =>
        statusCards.length === 0 ? null : (
          <Fragment key={status}>
            {group.statuses.length > 1 ? (
              <SubHeading status={status} count={statusCards.length} />
            ) : null}
            {statusCards.map((task) => (
              <BoardCard key={task.id} task={task} />
            ))}
          </Fragment>
        ),
      )}
      {count === 0 && composer === null ? (
        <div className="p-1 text-small text-faint">Empty</div>
      ) : null}
      <DropZones group={group} draggingStatus={draggingStatus} onDropTo={onDropTo} />
    </section>
  );
};
