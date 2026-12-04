import type { TaskView } from '@shared/validation/Board';
import type { LibraryChangeEntry } from '@shared/validation/LibraryChange';
import type { ScheduledRunDetail } from '@shared/validation/Scheduler';
import type { ReactElement, ReactNode, Ref } from 'react';

import { Badge } from '@/components/ui/Badge';
import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { KindTag } from '@/components/ui/KindTag';
import { ListBox, ListItem } from '@/components/ui/ListItem';
import { PanelHeader } from '@/components/ui/Panel';
import { cx } from '@/lib/cx';

import { useNow } from '@/lib/clock';

import {
  accessSwap,
  accessWords,
  directionText,
  holdingWord,
  isAccessRequest,
} from '../../hostAccess/logic/accessRequest';
import { useAgents, useProjects } from '../../library/api/queries';
import { ScheduledRow } from '../../scheduler/components/InboxItem';
import { useChange } from '../api/queries';
import type { NoteCleanup } from '../../notes/api/types';
import type { InboxItem, Selected } from '../logic/items';
import { cleanupLine } from '../logic/cleanup';
import { isSelected, mergeItems } from '../logic/items';
import { authorNames, cardMode, changeSummary, operationWord } from '../logic/present';
import type { Answered } from '../logic/waiting';
import { askerName } from '../logic/waiting';
import { Ago } from './DetailParts';
import { ChangeTargetRef, RowDot } from './RowParts';

/** The kinds an item can be filtered to. */
export type InboxFilter = 'all' | 'change' | 'approval' | 'cleanup' | 'scheduled';

const filters: ReadonlyArray<{ readonly value: InboxFilter; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'change', label: 'Changes' },
  { value: 'approval', label: 'Approvals' },
  { value: 'cleanup', label: 'Notes cleanup' },
  { value: 'scheduled', label: 'Scheduled jobs' },
];

const Mark = ({
  tone,
  children,
}: {
  readonly tone: 'ok' | 'crit' | 'warn' | 'dim';
  readonly children: ReactNode;
}): ReactElement => (
  <span
    className={cx(
      tone === 'ok' && 'text-ok',
      tone === 'crit' && 'text-crit',
      tone === 'dim' && 'text-dim',
      tone === 'warn' && 'rounded-chip bg-warn-soft px-[5px] py-0.5 text-warn',
    )}
  >
    {children}
  </span>
);

/** An access request's second line: what the agent holds now, and which way approving moves it. */
const AccessRowStatus = ({ entry }: { readonly entry: LibraryChangeEntry }): ReactElement => {
  const detail = useChange(entry.id).data;
  const now = useNow();
  const request = detail !== undefined && isAccessRequest(detail) ? detail : null;
  if (request === null || request.current === null || entry.status !== 'pending') {
    return <span>SSH access</span>;
  }
  const swap = accessSwap(request.current, request.proposed.until, now);
  return (
    <>
      <span>
        {accessWords(request.proposed.level)} · now {holdingWord(swap.now)}
      </span>
      <Mark tone={swap.direction === 'more' ? 'warn' : 'dim'}>{directionText(swap.direction)}</Mark>
    </>
  );
};

/**
 * The third line of a row: the operation, then whether it is with its authors, cannot be approved
 * (a request the server does not fold) or how it was decided.
 */
const RowStatus = ({
  entry,
  stale,
}: {
  readonly entry: LibraryChangeEntry;
  readonly stale: boolean;
}): ReactElement => {
  const decidedAgo =
    entry.decidedAt === null ? null : (
      <>
        {' '}
        <Ago iso={entry.decidedAt} />
      </>
    );
  return (
    <span className="flex items-center gap-2 text-dim">
      <ItemId id={entry.id} />
      <RowDot />
      {entry.kind === 'sshAccess' ? (
        <AccessRowStatus entry={entry} />
      ) : (
        <>
          <span>{operationWord(entry.operation)}</span>
          {entry.kind === 'org' || entry.kind === 'toolchain' ? null : <RowDot />}
          <ChangeTargetRef entry={entry} />
        </>
      )}
      {stale ? <Mark tone="warn">Stale</Mark> : null}
      {entry.status === 'pending' && cardMode(entry) === 'updating' ? (
        <Mark tone="warn">Being updated</Mark>
      ) : null}
      {entry.status === 'pending' && cardMode(entry) === 'dismiss' ? (
        <Mark tone="warn">Nobody can update it</Mark>
      ) : null}
      {entry.status === 'withdrawn' ? <Mark tone="dim">Withdrawn{decidedAgo}</Mark> : null}
      {entry.kind === 'sshAccess' && entry.status === 'pending' && entry.applyError !== null ? (
        <Mark tone="warn">Not granted</Mark>
      ) : null}
      {entry.status === 'approved' ? <Mark tone="ok">Approved{decidedAgo}</Mark> : null}
      {entry.status === 'rejected' ? <Mark tone="crit">Rejected{decidedAgo}</Mark> : null}
      {entry.status === 'replaced' ? (
        <Mark tone="dim">Replaced by change {entry.replacedById}</Mark>
      ) : null}
    </span>
  );
};

/** The third line of a card's row: where it sits, then how it was answered. */
const CardStatus = ({
  asked,
  answered,
}: {
  readonly asked: TaskView;
  readonly answered: Answered | null;
}): ReactElement => {
  const projects = useProjects().data;
  const project =
    asked.projectId === null
      ? 'No project'
      : (projects?.find((one) => one.id === asked.projectId)?.name ?? `Project ${asked.projectId}`);
  const ago = answered === null ? null : <Ago iso={answered.at} />;
  return (
    // the row's third line sets line-height 1; two lines of it (a narrow list) need room to breathe
    <span className="flex items-center gap-2 leading-[1.4] text-dim">
      <ItemId id={asked.id} />
      <span>· {project} · Blocked</span>
      {answered?.outcome === 'approved' ? <Mark tone="ok">Approved {ago}</Mark> : null}
      {answered?.outcome === 'rejected' ? <Mark tone="crit">Rejected {ago}</Mark> : null}
      {answered?.outcome === 'moved' ? <Mark tone="dim">Moved on {ago}</Mark> : null}
    </span>
  );
};

/** A cleanup's row: who proposed it, how long ago, and what it would change and save. */
const CleanupRow = ({
  cleanup,
  selected,
  onSelect,
}: {
  readonly cleanup: NoteCleanup;
  readonly selected: boolean;
  readonly onSelect: () => void;
}): ReactElement => {
  const agents = useAgents().data;
  const projects = useProjects().data;
  const where =
    cleanup.projectId === null
      ? 'no project'
      : (projects?.find((one) => one.id === cleanup.projectId)?.name ??
        `project ${cleanup.projectId}`);
  const iso = cleanup.proposedAt ?? cleanup.createdAt;
  return (
    <ListItem
      title={
        <span className="truncate text-row font-semibold">
          Cleanup of its always-on notes in {where}
        </span>
      }
      trailing={<Ago iso={iso} short />}
      meta={
        <span className="flex items-center gap-2 text-ui leading-[1.35] text-prose">
          <KindTag kind="cleanup" />
          <span className="truncate">
            {agents?.find((one) => one.id === cleanup.agentId)?.name ?? `agent ${cleanup.agentId}`}
          </span>
        </span>
      }
      footer={
        <span className="flex items-center gap-2 leading-[1.4] text-dim">
          <ItemId id={cleanup.id} />
          <span>· {cleanupLine(cleanup)}</span>
          {cleanup.status === 'approved' ? <Mark tone="ok">Approved</Mark> : null}
          {cleanup.status === 'rejected' ? <Mark tone="crit">Rejected</Mark> : null}
          {cleanup.status === 'refused' ? <Mark tone="crit">Refused</Mark> : null}
          {cleanup.status === 'open' && cleanup.staleNoteIds.length > 0 ? (
            <Mark tone="warn">Stale</Mark>
          ) : null}
        </span>
      }
      selected={selected}
      onSelect={onSelect}
    />
  );
};

interface ChangeListProps {
  readonly entries: ReadonlyArray<LibraryChangeEntry>;
  /** The cards waiting on the owner, and the ones answered since the page opened. */
  readonly cards: ReadonlyArray<TaskView>;
  readonly answered: ReadonlyArray<Answered>;
  /** The notes cleanups waiting on the owner, and the decided ones (approved, rejected, refused). */
  readonly openCleanups: ReadonlyArray<NoteCleanup>;
  readonly decidedCleanups: ReadonlyArray<NoteCleanup>;
  /** The scheduled jobs' reports waiting on the owner, and the ones Done moved to Read. */
  readonly openScheduled: ReadonlyArray<ScheduledRunDetail>;
  readonly readScheduled: ReadonlyArray<ScheduledRunDetail>;
  /** Why the waiting cards or cleanups could not be read, when they could not. */
  readonly cardsProblem: string | null;
  /** The waiting requests of a kind the server does not fold (git, SSH access, toolchain) that an approval would refuse. */
  readonly staleIds: ReadonlySet<number>;
  readonly selected: Selected | null;
  readonly onSelect: (selected: Selected) => void;
  readonly filter: InboxFilter;
  readonly onFilterChange: (filter: InboxFilter) => void;
  readonly decidedOpen: boolean;
  readonly onDecidedOpenChange: (open: boolean) => void;
  readonly scrollRef: Ref<HTMLDivElement>;
}

/**
 * The left list: what waits on the user (library changes, cards, notes cleanups and scheduled jobs' reports together, newest
 * first), then a folded "Decided" group holding what was approved, rejected, refused, replaced,
 * dismissed or answered elsewhere.
 * Filter chips narrow both.
 */
export const ChangeList = ({
  entries,
  cards,
  answered,
  openCleanups,
  decidedCleanups,
  openScheduled,
  readScheduled,
  cardsProblem,
  staleIds,
  selected,
  onSelect,
  filter,
  onFilterChange,
  decidedOpen,
  onDecidedOpenChange,
  scrollRef,
}: ChangeListProps): ReactElement => {
  const all = mergeItems(entries, cards, answered, {
    cleanups: { open: openCleanups, decided: decidedCleanups },
    scheduled: { open: openScheduled, read: readScheduled },
  });
  const waitingAll = all.open.length;
  const count = (kind: InboxFilter): number =>
    all.open.filter((item) => kind === 'all' || item.kind === kind).length;
  const waiting = all.open.filter((item) => filter === 'all' || item.kind === filter);
  const decided = all.decided.filter((item) => filter === 'all' || item.kind === filter);

  const row = (item: InboxItem): ReactElement => {
    if (item.kind === 'scheduled') {
      return (
        <ScheduledRow
          key={`scheduled-${item.id}`}
          run={item.run}
          selected={isSelected(item, selected)}
          onSelect={() => onSelect({ kind: 'scheduled', id: item.id })}
        />
      );
    }
    if (item.kind === 'cleanup') {
      return (
        <CleanupRow
          key={`cleanup-${item.id}`}
          cleanup={item.cleanup}
          selected={isSelected(item, selected)}
          onSelect={() => onSelect({ kind: 'cleanup', id: item.id })}
        />
      );
    }
    return item.kind === 'change' ? (
      <ListItem
        key={`change-${item.id}`}
        title={<span className="truncate text-row font-semibold">{changeSummary(item.entry)}</span>}
        trailing={<Ago iso={item.entry.createdAt} short />}
        meta={
          <span className="flex items-center gap-2 text-ui leading-[1.35] text-prose">
            <KindTag kind="change" />
            <span className="truncate">{authorNames(item.entry)}</span>
          </span>
        }
        footer={<RowStatus entry={item.entry} stale={staleIds.has(item.id)} />}
        selected={isSelected(item, selected)}
        onSelect={() => onSelect({ kind: 'change', id: item.id })}
      />
    ) : (
      <ListItem
        key={`approval-${item.id}`}
        title={<span className="truncate text-row font-semibold">{item.asked.title}</span>}
        trailing={<Ago iso={item.asked.statusChangedAt} short />}
        meta={
          <span className="flex items-center gap-2 text-ui leading-[1.35] text-prose">
            <KindTag kind="approval" />
            <span className="truncate">{askerName(item.asked)}</span>
          </span>
        }
        footer={<CardStatus asked={item.asked} answered={item.answered} />}
        selected={isSelected(item, selected)}
        onSelect={() => onSelect({ kind: 'approval', id: item.id })}
      />
    );
  };

  return (
    <>
      <PanelHeader
        title="Inbox"
        action={
          waitingAll > 0 ? (
            <Badge tone="warn">{waitingAll} waiting</Badge>
          ) : (
            <Badge>All clear</Badge>
          )
        }
      />
      <div
        role="group"
        aria-label="Filter by kind"
        className="flex flex-none flex-wrap px-2 pb-2.5"
      >
        {filters.map(({ value, label }) => (
          <FilterChip
            key={value}
            pressed={filter === value}
            onPressedChange={() => onFilterChange(value)}
            {...(count(value) > 0 ? { count: count(value) } : {})}
          >
            {label}
          </FilterChip>
        ))}
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto pb-2">
        {cardsProblem === null ? null : (
          <p role="alert" className="m-0 px-4 py-2.5 text-ui text-warn">
            {cardsProblem}
          </p>
        )}
        {waiting.length > 0 ? (
          <ListBox aria-label="Waiting on you" className="gap-px">
            {waiting.map(row)}
          </ListBox>
        ) : (
          <p className="m-0 px-4 py-5 text-ui text-dim">
            {filter === 'all' ? 'Nothing is waiting on you.' : 'Nothing waiting in this kind.'}
          </p>
        )}
        {decided.length > 0 ? (
          <>
            <button
              type="button"
              aria-expanded={decidedOpen}
              onClick={() => onDecidedOpenChange(!decidedOpen)}
              className="mt-2.5 flex w-full items-center gap-2 border-0 border-t border-line-solid bg-transparent px-4 py-2.5 text-left text-label leading-none font-medium text-dim hover:bg-surface-2 hover:text-fg max-[760px]:py-3.5"
            >
              Decided <em className="font-mono text-micro not-italic">{decided.length}</em>
              <Icon
                name="chevron"
                size={14}
                className={cx('ml-auto transition-transform', decidedOpen && 'rotate-90')}
              />
            </button>
            {decidedOpen ? (
              <ListBox aria-label="Decided" className="gap-px">
                {decided.map(row)}
              </ListBox>
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );
};
