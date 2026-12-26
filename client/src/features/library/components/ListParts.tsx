import type { ReactElement, ReactNode } from 'react';

import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { SearchBox } from '@/components/ui/SearchBox';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';

import type { SortColumn } from '../logic/libraryLists';

/*
 * The pieces every "attach many" list in the Library shares: a toolbar of search and filter chips,
 * a one-line summary, and the cells of a dense row.
 */

/** The columns of an attach list: checkbox, name, tag, scope, a right-aligned figure, chevron. */
export const attachColumns = '16px minmax(140px,1.1fr) 92px minmax(0,1.5fr) 52px 14px';
/** The same with a wider figure column, for bulk edit's "2 of 3". */
export const bulkColumns = '16px minmax(140px,1.1fr) 92px minmax(0,1.5fr) 64px 14px';

export interface ChipOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
  readonly count?: number;
  readonly tip?: string;
}

interface ListToolbarProps<Value extends string> {
  readonly search: string;
  readonly onSearchChange: (search: string) => void;
  /** What the list holds, for the placeholder and the box's name: "Search rules". */
  readonly noun: string;
  readonly chips: ReadonlyArray<ChipOption<Value>>;
  readonly chip: Value;
  readonly onChipChange: (chip: Value) => void;
}

export const ListToolbar = <Value extends string>({
  search,
  onSearchChange,
  noun,
  chips,
  chip,
  onChipChange,
}: ListToolbarProps<Value>): ReactElement => (
  <div className="flex flex-none flex-wrap items-center gap-2.5">
    <SearchBox
      value={search}
      onValueChange={onSearchChange}
      placeholder={`Search ${noun}`}
      aria-label={`Search ${noun}`}
      className="min-w-[200px] flex-1"
    />
    <div role="group" aria-label={`Filter ${noun}`} className="flex flex-wrap gap-0.5">
      {chips.map((option) => (
        <FilterChip
          key={option.value}
          pressed={chip === option.value}
          onPressedChange={() => onChipChange(option.value)}
          {...(option.count === undefined ? {} : { count: option.count })}
          {...(option.tip === undefined ? {} : { tip: option.tip })}
        >
          {option.label}
        </FilterChip>
      ))}
    </div>
  </div>
);

const tagTones: Record<string, string> = {
  ALWAYS: 'text-acc',
  GLOB: 'text-acc-2',
  RELEVANCE: 'text-warn',
};

/** A short mono tag in a row: a rule's trigger in its colour, anything else faint. */
export const TagCell = ({
  tag,
  tip,
  dim = false,
}: {
  readonly tag: string;
  /** What the tag means, for one that could be read two ways. */
  readonly tip?: string | undefined;
  /** A tag that says where the item comes from, in dim rather than faint text (the "via" reason). */
  readonly dim?: boolean;
}): ReactElement => {
  const cell = (
    <span
      className={cx(
        'truncate font-mono text-micro font-medium tracking-[0.02em]',
        tagTones[tag] ?? (dim ? 'text-dim' : 'text-faint'),
      )}
    >
      {tag}
    </span>
  );
  return tip === undefined || tag === '' ? cell : <Tooltip content={tip}>{cell}</Tooltip>;
};

/**
 * The name cell: dim when not attached, full strength when it is, struck through when excluded.
 * A `detail` is the item's other name in faint mono beside it, taking the room the name leaves.
 */
export const NameCell = ({
  name,
  on,
  struck = false,
  detail,
  notes,
  itemId,
}: {
  readonly name: string;
  readonly itemId?: number | string;
  readonly on: boolean;
  readonly struck?: boolean;
  readonly detail?: string | undefined;
  readonly notes?: ReactNode;
}): ReactElement => (
  <span className="flex min-w-0 items-center gap-2">
    <span
      title={name}
      className={cx(
        'truncate',
        on ? 'font-medium text-fg' : 'text-dim',
        struck && 'text-faint line-through decoration-faint',
      )}
    >
      {name}
    </span>
    {itemId === undefined ? null : <ItemId id={itemId} />}
    {detail === undefined ? null : (
      <span title={detail} className="min-w-0 flex-1 truncate font-mono text-micro text-faint">
        {detail}
      </span>
    )}
    {notes}
  </span>
);

/** What a row is for, or where it loads: mono for code-like text, sans for prose. */
export const ScopeCell = ({
  children,
  prose = false,
}: {
  readonly children: ReactNode;
  readonly prose?: boolean;
}): ReactElement => (
  <span
    {...(typeof children === 'string' ? { title: children } : {})}
    className={cx(
      'truncate text-faint',
      prose ? 'text-label leading-none' : 'font-mono text-small leading-none',
    )}
  >
    {children}
  </span>
);

export const FigureCell = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span className="text-right font-mono text-small leading-none text-dim tabular-nums">
    {children}
  </span>
);

export const ChevronCell = ({ open }: { readonly open: boolean }): ReactElement => (
  <span className="text-faint">
    <Icon name="chevron" size={14} className={cx('transition-transform', open && 'rotate-90')} />
  </span>
);

/** The details under an opened row: what the item is, a preview, and a way to open it. */
export const RowDetails = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div
    role="row"
    className="grid gap-2 border-b border-line bg-surface-2 pr-2.5 pb-3 pl-[38px] text-ui leading-normal text-dim"
  >
    {children}
  </div>
);

/** A mark at the start of a group a role brings in: its items link to the agent through the role. */
export const LinkMark = (): ReactElement => (
  <Tooltip content="Linked through a role">
    <span
      tabIndex={0}
      aria-label="Linked through a role"
      className="w-4 text-center text-ui text-acc"
    >
      ⇄
    </span>
  </Tooltip>
);

/**
 * "Name Tokens …" for a list that has no column header of its own, such as the sidebar: the same
 * header buttons as a table's, so a click orders by the column, a second reverses it,
 * and an arrow marks the active one.
 */
export const SortBar = <Row,>({
  noun,
  columns,
  sort,
  onSortChange,
}: {
  /** What the list holds: "rules". */
  readonly noun: string;
  readonly columns: ReadonlyArray<SortColumn<Row>>;
  readonly sort: SortState | null;
  readonly onSortChange: (next: SortState) => void;
}): ReactElement => (
  <div role="table" aria-label={`Sort ${noun}`}>
    <div
      role="row"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 px-0.5 text-meta leading-none font-medium whitespace-nowrap text-faint"
    >
      {columns.map((column) => (
        <SortableTableHeader
          key={column.key}
          label={column.label}
          sortKey={column.key}
          kind={column.kind}
          sort={sort}
          onSortChange={onSortChange}
        />
      ))}
    </div>
  </div>
);

/** The first lines of a rule's or runbook's text, for the peek under an opened row. */
export const ContentPreview = ({ text }: { readonly text: string }): ReactElement | null => {
  const lines = text.trim().split('\n');
  const shown = lines.slice(0, 8).join('\n');
  const cut = shown.length > 600 || lines.length > 8;
  return shown === '' ? null : (
    <pre
      aria-label="Preview"
      className="m-0 max-h-[150px] overflow-hidden rounded-control bg-bg px-2.5 py-2 font-mono text-small leading-[1.5] whitespace-pre-wrap text-dim"
    >
      {cut ? `${shown.slice(0, 600).trimEnd()} …` : shown}
    </pre>
  );
};
