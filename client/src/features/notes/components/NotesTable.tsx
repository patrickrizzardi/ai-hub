import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { cx } from '@/lib/cx';
import type { SortKind, SortState } from '@/lib/sort';

import type { Note } from '../api/types';
import type { Names } from '../logic/names';
import { daysSince, needsLook, tokenCost } from '../logic/notes';
import {
  ageText,
  ArchivedTag,
  ConfirmedText,
  dayText,
  ExpiryText,
  TokenText,
  TriggerTag,
  UnconfirmedFlag,
} from './Atoms';

/*
 * The notes as a table (docs/mockups/notes.html). Its own column decides the layout, not the
 * viewport: the list sits in a `list` container, and at 900px or less every row folds into a title
 * with its Read when line, the trigger beside it, and one line of facts under them. The header
 * hides there, as in the mockup.
 */

const columns = 'grid-cols-[64px_minmax(0,2.6fr)_140px_150px_84px_96px_156px_112px]';

const headers: ReadonlyArray<{
  readonly label: string;
  readonly key: string;
  readonly kind: SortKind;
}> = [
  { label: 'Id', key: 'id', kind: 'number' },
  { label: 'Note', key: 'title', kind: 'text' },
  { label: 'Owner', key: 'owner', kind: 'text' },
  { label: 'Shared with', key: 'scope', kind: 'text' },
  { label: 'Trigger', key: 'trigger', kind: 'text' },
  { label: 'Tokens', key: 'tokens', kind: 'number' },
  { label: 'Confirmed', key: 'confirmed', kind: 'number' },
  { label: 'Expires', key: 'expires', kind: 'number' },
];

interface NotesTableProps {
  readonly notes: ReadonlyArray<Note>;
  readonly selectedId: number | null;
  readonly sort: SortState;
  readonly onSortChange: (next: SortState) => void;
  readonly onSelect: (id: number) => void;
  readonly onRestore: (note: Note) => void;
  readonly restoringId: number | null;
  readonly names: Names;
  readonly now: Date;
}

const RestoreButton = ({
  note,
  busy,
  onRestore,
}: {
  readonly note: Note;
  readonly busy: boolean;
  readonly onRestore: (note: Note) => void;
}): ReactElement => (
  <button
    type="button"
    aria-label={`Restore ${note.title}`}
    aria-disabled={busy}
    onClick={(event) => {
      event.stopPropagation();
      if (!busy) {
        onRestore(note);
      }
    }}
    className="inline-flex cursor-pointer items-center gap-1.5 rounded-control border-0 bg-transparent p-1 text-ui text-acc hover:text-acc-2 aria-disabled:opacity-50"
  >
    <Icon name="restore" size={13} />
    {busy ? 'Restoring…' : 'Restore'}
  </button>
);

const Row = ({
  note,
  selected,
  onSelect,
  onRestore,
  restoring,
  names,
  now,
}: {
  readonly note: Note;
  readonly selected: boolean;
  readonly onSelect: (id: number) => void;
  readonly onRestore: (note: Note) => void;
  readonly restoring: boolean;
  readonly names: Names;
  readonly now: Date;
}): ReactElement => {
  const archived = note.archivedAt !== null;
  const cost = tokenCost(note);
  const costWhen = note.trigger === 'ALWAYS' ? 'every session' : 'when picked';
  const days = daysSince(note.lastConfirmedAt, now);
  const dim = archived ? 'text-dim' : 'text-prose';
  return (
    <div
      role="row"
      tabIndex={0}
      aria-selected={selected}
      aria-label={note.title}
      onClick={() => onSelect(note.id)}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          onSelect(note.id);
        }
      }}
      className={cx(
        'grid cursor-pointer items-center gap-3 border-b border-l-2 border-b-line px-2 py-[9px] text-ui',
        columns,
        `@max-[901px]/list:grid-cols-[minmax(0,1fr)_auto] @max-[901px]/list:items-start @max-[901px]/list:gap-x-2.5 @max-[901px]/list:gap-y-1 @max-[901px]/list:px-1.5 @max-[901px]/list:py-2.5`,
        selected
          ? 'border-l-acc bg-hover'
          : 'border-l-transparent hover:bg-surface-2 focus-visible:bg-surface-2',
      )}
    >
      <span role="cell" className="@max-[901px]/list:hidden">
        <ItemId id={note.id} />
      </span>
      <span
        role="cell"
        className={`grid min-w-0 gap-[3px] @max-[901px]/list:col-start-1 @max-[901px]/list:row-start-1`}
      >
        <b className={cx('truncate font-medium', archived ? 'text-dim' : 'text-fg')}>
          {note.title}
        </b>
        <span className="truncate text-ui text-dim">
          <span>Read when </span>
          <i className="text-prose not-italic">{note.readWhen.replace(/^Read when\s*/, '')}</i>
        </span>
      </span>
      <span role="cell" className={cx('min-w-0 leading-[1.35]', dim, `@max-[901px]/list:hidden`)}>
        {names.agent(note.agentId)}
      </span>
      <span role="cell" className={cx('min-w-0 leading-[1.35]', dim, `@max-[901px]/list:hidden`)}>
        {names.sharing(note)}
        <small className="block text-small text-dim">{names.where(note.projectIds)}</small>
      </span>
      <span role="cell" className={`@max-[901px]/list:col-start-2 @max-[901px]/list:row-start-1`}>
        {archived ? <ArchivedTag /> : <TriggerTag trigger={note.trigger} />}
      </span>
      <span role="cell" className={`@max-[901px]/list:hidden`}>
        <TokenText note={note} />
      </span>
      <span role="cell" className={`@max-[901px]/list:hidden`}>
        {archived && note.archivedAt !== null ? (
          <span className="font-mono text-ui text-dim">{dayText(note.archivedAt, now)}</span>
        ) : (
          <ConfirmedText note={note} now={now} />
        )}
      </span>
      <span role="cell" className={`@max-[901px]/list:hidden`}>
        {archived ? (
          <RestoreButton note={note} busy={restoring} onRestore={onRestore} />
        ) : (
          <ExpiryText note={note} now={now} />
        )}
      </span>
      <div
        className={`hidden flex-wrap gap-x-3 gap-y-1 text-small text-dim @max-[901px]/list:col-span-2 @max-[901px]/list:flex`}
      >
        <ItemId id={note.id} />
        <span>{names.agent(note.agentId)}</span>
        <span>
          {names.sharing(note)} · {names.where(note.projectIds)}
        </span>
        <span>
          <span className="font-mono text-prose">{cost ?? '—'}</span> tok {costWhen}
        </span>
        {archived && note.archivedAt !== null ? (
          <span>Archived {dayText(note.archivedAt, now)}</span>
        ) : (
          <>
            {needsLook(note, now) ? (
              <UnconfirmedFlag days={days} />
            ) : (
              <span>confirmed {ageText(days)}</span>
            )}
            {note.expiresAt === null ? null : <span>expires {dayText(note.expiresAt, now)}</span>}
          </>
        )}
        {archived ? <RestoreButton note={note} busy={restoring} onRestore={onRestore} /> : null}
      </div>
    </div>
  );
};

export const NotesTable = ({
  notes,
  selectedId,
  sort,
  onSortChange,
  onSelect,
  onRestore,
  restoringId,
  names,
  now,
}: NotesTableProps): ReactElement => (
  <div
    role="table"
    aria-label="Notes"
    className="mx-[18px] mb-6 border-t border-line @max-[901px]/list:mx-3.5"
  >
    <div
      role="row"
      className={cx(
        'grid items-center gap-3 border-b border-line px-2 py-1.5 text-small text-dim',
        columns,
        `@max-[901px]/list:hidden`,
      )}
    >
      {headers.map((header) => (
        <SortableTableHeader
          key={header.key}
          label={header.label}
          sortKey={header.key}
          kind={header.kind}
          sort={sort}
          onSortChange={onSortChange}
        />
      ))}
    </div>
    {notes.map((note) => (
      <Row
        key={note.id}
        note={note}
        selected={note.id === selectedId}
        onSelect={onSelect}
        onRestore={onRestore}
        restoring={restoringId === note.id}
        names={names}
        now={now}
      />
    ))}
  </div>
);
