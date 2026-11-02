import type { LibraryChangeEntry } from '@shared/validation/LibraryChange';
import type { ReactElement, ReactNode, Ref } from 'react';

import { Badge } from '@/components/ui/Badge';
import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { KindTag } from '@/components/ui/KindTag';
import { ListBox, ListItem } from '@/components/ui/ListItem';
import { PanelHeader } from '@/components/ui/Panel';
import { cx } from '@/lib/cx';

import { changeSummary, proposerName } from '../logic/present';
import { Ago } from './DetailParts';

/** The kinds an item can be filtered to. */
export type InboxFilter = 'all' | 'change';

const filters: ReadonlyArray<{ readonly value: InboxFilter; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'change', label: 'Changes' },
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

/** The third line of a row: the operation, then whether it is stale or how it was decided. */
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
      <span>{entry.operation === 'create' ? 'Create' : 'Update'}</span>
      {stale ? <Mark tone="warn">Stale</Mark> : null}
      {entry.status === 'approved' ? <Mark tone="ok">Approved{decidedAgo}</Mark> : null}
      {entry.status === 'rejected' ? <Mark tone="crit">Rejected{decidedAgo}</Mark> : null}
      {entry.status === 'replaced' ? (
        <Mark tone="dim">Replaced by change {entry.replacedById}</Mark>
      ) : null}
    </span>
  );
};

interface ChangeListProps {
  readonly entries: ReadonlyArray<LibraryChangeEntry>;
  /** The waiting requests an approval would refuse. */
  readonly staleIds: ReadonlySet<number>;
  readonly selectedId: number | null;
  readonly onSelect: (id: number) => void;
  readonly filter: InboxFilter;
  readonly onFilterChange: (filter: InboxFilter) => void;
  readonly decidedOpen: boolean;
  readonly onDecidedOpenChange: (open: boolean) => void;
  readonly scrollRef: Ref<HTMLDivElement>;
}

/**
 * The left list: what waits on the user, then a folded "Decided" group holding what was approved,
 * rejected or replaced. Filter chips narrow both.
 */
export const ChangeList = ({
  entries,
  staleIds,
  selectedId,
  onSelect,
  filter,
  onFilterChange,
  decidedOpen,
  onDecidedOpenChange,
  scrollRef,
}: ChangeListProps): ReactElement => {
  // a library change is the only kind of item that exists, so each filter keeps every entry
  const waiting = entries.filter((entry) => entry.status === 'pending');
  const decided = entries.filter((entry) => entry.status !== 'pending');
  const waitingAll = waiting.length;

  const row = (entry: LibraryChangeEntry): ReactElement => (
    <ListItem
      key={entry.id}
      title={
        <span className="flex items-center gap-2">
          <KindTag kind="change" />
          <span className="truncate text-row font-semibold">{proposerName(entry)}</span>
        </span>
      }
      trailing={<Ago iso={entry.createdAt} short />}
      meta={<span className="text-ui leading-[1.35] text-prose">{changeSummary(entry)}</span>}
      footer={<RowStatus entry={entry} stale={staleIds.has(entry.id)} />}
      selected={entry.id === selectedId}
      onSelect={() => onSelect(entry.id)}
    />
  );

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
            {...(waitingAll > 0 ? { count: waitingAll } : {})}
          >
            {label}
          </FilterChip>
        ))}
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto pb-2">
        {waiting.length > 0 ? (
          <ListBox aria-label="Waiting on you" className="gap-px">
            {waiting.map(row)}
          </ListBox>
        ) : (
          <p className="m-0 px-4 py-5 text-ui text-dim">Nothing is waiting on you.</p>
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
