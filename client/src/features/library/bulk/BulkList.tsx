import { capitalise } from '@/lib/words';
import type { ReactElement, ReactNode } from 'react';
import { Fragment, useState } from 'react';

import type { CheckState } from '@/components/ui/Checkbox';
import { CollapsibleGroupHeader } from '@/components/ui/CollapsibleGroupHeader';
import { DenseHeaderRow, DenseList } from '@/components/ui/DenseRow';
import { EmptyState } from '@/components/ui/EmptyState';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { TokenSummary } from '@/components/ui/TokenSummary';
import type { SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';

import { bulkColumns, ContentPreview, ListToolbar, RowDetails } from '../components/ListParts';
import { matchesSearch } from '../logic/libraryLists';
import type { ItemChange } from '../logic/staged';
import { shownCheck } from '../logic/staged';
import { BulkRow } from './BulkRow';

/** One item in a bulk list, with everything the list needs to show, search, sort and stage it. */
export interface BulkEntry {
  readonly id: number | string;
  readonly name: string;
  /** The item's other name, shown faint beside the name and searched with it. */
  readonly detail?: string;
  readonly tag: string;
  /** What the tag means, for one that could be read two ways. */
  readonly tagTip?: string;
  readonly scope: string;
  /** The scope is prose rather than a code-like value. */
  readonly prose: boolean;
  /** What the opened row says the item is. */
  readonly details: string;
  /** The item's text, previewed under the opened row; empty for none. */
  readonly preview: string;
  /** How many of the selection have it today. */
  readonly have: number;
  /** Why the item cannot be staged, when something else decides it. */
  readonly locked?: string;
  readonly change: ItemChange;
  readonly onChange: (change: ItemChange) => void;
}

export interface BulkGroupData {
  readonly key: string;
  readonly label: string;
  readonly source: ReactNode;
  readonly tip?: string;
  /** Whether the group's own box stages all of its items together. */
  readonly groupBox?: boolean;
  readonly entries: ReadonlyArray<BulkEntry>;
}

/** A filter chip beyond the common ones: keeps the groups its test accepts. */
export interface GroupChip {
  readonly value: string;
  readonly label: string;
  readonly tip: string;
  readonly keeps: (group: BulkGroupData) => boolean;
}

const sortKinds = { name: 'text', tag: 'text', scope: 'text', have: 'number' } as const;
type SortKey = keyof typeof sortKinds;

const cellOf = (entry: BulkEntry, key: SortKey): number | string => {
  const cells = { name: entry.name, tag: entry.tag, scope: entry.scope, have: entry.have };
  return cells[key];
};

/** Whether the common filter chip keeps the item; a chip of a group chip's own keeps all here. */
const keptByChip = (entry: BulkEntry, chip: string, total: number): boolean => {
  switch (chip) {
    case 'staged':
      return entry.change !== 'keep';
    case 'mixed':
      return entry.locked === undefined && entry.have > 0 && entry.have < total;
    case 'none':
      return entry.locked === undefined && entry.have === 0;
    default:
      return true;
  }
};

/** The group's own box: ticked when every item will be on all, half for some, empty for none. */
const groupCheck = (checks: ReadonlyArray<CheckState>): CheckState => {
  if (checks.every((check) => check === true)) {
    return true;
  }
  return checks.every((check) => check === false) ? false : 'indeterminate';
};

const boxOf = (entry: BulkEntry, total: number): CheckState =>
  shownCheck(entry.change, entry.have, total);

/** What ticking (or unticking) a group's box asks of one item: nothing when it already holds. */
const wanted = (entry: BulkEntry, tick: boolean, total: number): ItemChange => {
  if (tick) {
    return entry.have >= total ? 'keep' : 'add';
  }
  return entry.have <= 0 ? 'keep' : 'remove';
};

const Group = ({
  group,
  rows,
  total,
  opened,
  onOpenedChange,
}: {
  readonly group: BulkGroupData;
  readonly rows: ReadonlyArray<BulkEntry>;
  readonly total: number;
  readonly opened: string | null;
  readonly onOpenedChange: (key: string | null) => void;
}): ReactElement => {
  const [open, setOpen] = useState(true);
  const checks = group.entries.map((entry) => boxOf(entry, total));
  const full = checks.filter((check) => check === true).length;
  const groupState = groupCheck(
    group.entries.filter((entry) => entry.locked === undefined).map((entry) => boxOf(entry, total)),
  );
  const box =
    group.groupBox === true
      ? {
          checked: groupState,
          checkedTip:
            'Stages every tool in this group for all of the selected agents: tick to add them to all, untick to remove them from all. Nothing saves until Review and save.',
          onCheckedChange: (tick: boolean): void => {
            for (const entry of group.entries.filter((item) => item.locked === undefined)) {
              entry.onChange(wanted(entry, tick, total));
            }
          },
        }
      : { leading: <span /> };
  return (
    <>
      <CollapsibleGroupHeader
        label={group.label}
        {...(group.tip === undefined ? {} : { labelTip: group.tip })}
        source={group.source}
        count={`${full} of ${group.entries.length} on all ${total}`}
        open={open}
        onOpenChange={setOpen}
        {...box}
      />
      {open
        ? rows.map((entry) => {
            const key = `${group.key}:${entry.id}`;
            const isOpen = opened === key;
            return (
              <Fragment key={key}>
                <BulkRow
                  name={entry.name}
                  {...(entry.detail === undefined ? {} : { detail: entry.detail })}
                  tag={entry.tag}
                  {...(entry.tagTip === undefined ? {} : { tagTip: entry.tagTip })}
                  scope={entry.scope}
                  prose={entry.prose}
                  have={entry.have}
                  total={total}
                  change={entry.change}
                  onChange={entry.onChange}
                  locked={entry.locked}
                  expanded={isOpen}
                  onSelect={() => onOpenedChange(isOpen ? null : key)}
                />
                {isOpen ? (
                  <RowDetails>
                    <span>{entry.details}</span>
                    <ContentPreview text={entry.preview} />
                  </RowDetails>
                ) : null}
              </Fragment>
            );
          })
        : null}
    </>
  );
};

interface BulkListProps {
  /** What the list holds, for the search box and the table's name: "rules". */
  readonly noun: string;
  readonly nameLabel: string;
  /** The tag column's header; omitted for a list whose rows carry no tag. */
  readonly tagLabel?: string;
  readonly scopeLabel: string;
  readonly groups: ReadonlyArray<BulkGroupData>;
  /** How many agents are selected. */
  readonly total: number;
  /** The one-line summary above the list. */
  readonly summary: ReactNode;
  readonly extraChips?: ReadonlyArray<GroupChip>;
  /** Shown instead of the list when it has nothing at all. */
  readonly empty?: { readonly title: string; readonly description: string };
}

/**
 * One list of bulk edit, the single-agent editor's list over the whole selection: search and
 * filter chips on top, a one-line summary, sortable columns (the "Have it" count by value), dense
 * rows whose box stages the change, and a click on a row for what it is and a preview.
 */
export const BulkList = ({
  noun,
  nameLabel,
  tagLabel,
  scopeLabel,
  groups,
  total,
  summary,
  extraChips = [],
  empty,
}: BulkListProps): ReactElement => {
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<string>('all');
  const [sort, setSort] = useState<SortState | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  if (empty !== undefined && groups.every((group) => group.entries.length === 0)) {
    return <EmptyState className="h-full" title={empty.title} description={empty.description} />;
  }
  const everyEntry = groups.flatMap((group) => group.entries);
  const passes = (entry: BulkEntry): boolean =>
    keptByChip(entry, chip, total) &&
    matchesSearch(search, entry.name, entry.detail ?? '', entry.details, entry.scope);
  const groupChip = extraChips.find((candidate) => candidate.value === chip);
  const visible = groups
    .filter((group) => groupChip === undefined || groupChip.keeps(group))
    .reduce((sum, group) => sum + group.entries.filter(passes).length, 0);
  const header = (label: string, key: SortKey): ReactElement => (
    <SortableTableHeader
      label={label}
      sortKey={key}
      kind={sortKinds[key]}
      sort={sort}
      onSortChange={setSort}
      {...(key === 'have' ? { align: 'end' as const } : {})}
    />
  );
  return (
    <>
      <ListToolbar
        noun={noun}
        search={search}
        onSearchChange={setSearch}
        chip={chip}
        onChipChange={setChip}
        chips={[
          {
            value: 'all',
            label: 'All',
            count: everyEntry.length,
            tip: 'Everything in the library',
          },
          {
            value: 'staged',
            label: 'Staged',
            count: everyEntry.filter((entry) => entry.change !== 'keep').length,
            tip: 'Changes waiting for Review and save',
          },
          {
            value: 'mixed',
            label: 'Some have it',
            count: everyEntry.filter((entry) => keptByChip(entry, 'mixed', total)).length,
            tip: 'On some of the selected agents but not all, so the box is half-ticked',
          },
          {
            value: 'none',
            label: 'None have it',
            count: everyEntry.filter((entry) => keptByChip(entry, 'none', total)).length,
            tip: 'On none of the selected agents today',
          },
          ...extraChips.map(({ value, label, tip, keeps }) => ({
            value,
            label,
            tip,
            count: groups.filter(keeps).reduce((sum, group) => sum + group.entries.length, 0),
          })),
        ]}
      />
      <TokenSummary>{summary}</TokenSummary>
      <DenseList label={capitalise(noun)}>
        <DenseHeaderRow columns={bulkColumns}>
          <span />
          {header(nameLabel, 'name')}
          {tagLabel === undefined ? <span /> : header(tagLabel, 'tag')}
          {header(scopeLabel, 'scope')}
          {header('Have it', 'have')}
          <span />
        </DenseHeaderRow>
        {visible === 0 ? (
          <EmptyState
            title="Nothing matches"
            description="Clear the search or pick another filter."
          />
        ) : null}
        {groups.map((group) => {
          if (groupChip !== undefined && !groupChip.keeps(group)) {
            return null;
          }
          const shown = group.entries.filter(passes);
          if (shown.length === 0) {
            return null;
          }
          const rows =
            sort === null
              ? shown
              : sortRows(
                  shown,
                  (entry) => cellOf(entry, sort.key as SortKey),
                  sortKinds[sort.key as SortKey],
                  sort.direction,
                );
          return (
            <Group
              key={group.key}
              group={group}
              rows={rows}
              total={total}
              opened={opened}
              onOpenedChange={setOpened}
            />
          );
        })}
      </DenseList>
    </>
  );
};
