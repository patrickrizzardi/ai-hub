import type { ReactElement } from 'react';
import { useId } from 'react';

import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';
import { nextSort } from '@/lib/sort';

import type { UsageScope } from '../api/queries';
import type { ExpandableRow } from '../api/useExpansion';
import { useExpansion } from '../api/useExpansion';
import type { CardModel, SortOption } from '../logic/cards';
import type { ExpansionLine } from '../logic/expansion';
import { formatUsageSecs, formatUsageTokens } from '../logic/format';
import { LineFindings } from './LineFindings';
import { ModelChip } from './ModelChip';
import { Chevron } from './LensTable';
import { EmptyAnnouncement, LiveRegion, LoadingLine } from './Notes';
import { StatusBadge } from './StatusBadge';

/*
 * The phone's list (docs/mockups/usage.html, `cards()` under the 700px media query): a Sort row
 * where the column headers were, and a card for each row in place of a table row. An agent's card
 * opens its detail; a chat's, task's or plan's expands beneath itself like the table's row.
 */

const arrows = { asc: '↑', desc: '↓' } as const;
const directionWords = { asc: 'ascending', desc: 'descending' } as const;

export const SortRow = ({
  options,
  sort,
  onSortChange,
}: {
  readonly options: ReadonlyArray<SortOption>;
  readonly sort: SortState;
  readonly onSortChange: (sort: SortState) => void;
}): ReactElement => (
  <div
    role="group"
    aria-label="Sort by"
    className="flex [scrollbar-width:none] items-center gap-0.5 overflow-x-auto border-b border-line px-3.5 pt-1.5 pb-2 text-small"
  >
    <span className="mr-1 flex-none text-faint">Sort</span>
    {options.map((option) => {
      const active = sort.key === option.key;
      return (
        <button
          key={option.key}
          type="button"
          aria-pressed={active}
          {...(active
            ? { 'aria-label': `${option.label}, ${directionWords[sort.direction]}` }
            : {})}
          onClick={() =>
            onSortChange(
              nextSort(
                sort,
                option.key,
                option.key === 'name' || option.text === true ? 'text' : 'number',
              ),
            )
          }
          className={cx(
            'inline-flex min-h-10 flex-none cursor-pointer items-center gap-1.5 rounded-control border-0 bg-transparent px-2 whitespace-nowrap',
            active ? 'text-fg' : 'text-dim',
          )}
        >
          {option.label}
          {active ? (
            <i aria-hidden="true" className="text-micro text-acc not-italic">
              {arrows[sort.direction]}
            </i>
          ) : null}
        </button>
      );
    })}
  </div>
);

const Figures = ({
  figures,
  className,
}: {
  readonly figures: CardModel['figures'];
  readonly className: string;
}): ReactElement => (
  <span className={cx('grid gap-2', className)}>
    {figures.map((figure) => (
      <span
        key={figure.label}
        className="grid gap-[3px] font-mono text-body leading-none font-medium tabular-nums"
      >
        <em className="font-sans text-micro font-normal text-faint not-italic">{figure.label}</em>{' '}
        {figure.value}
        <span className="sr-only">, </span>
      </span>
    ))}
  </span>
);

const CardLine = ({ line }: { readonly line: ExpansionLine }): ReactElement => (
  <li className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2.5 border-t border-line py-[5px] text-label">
    <span className="flex min-w-0 items-center gap-2 overflow-hidden">
      <span
        aria-hidden="true"
        className="inline-block flex-none pr-0.5 text-right font-mono text-small text-faint"
        style={{ width: line.depth * 18 }}
      >
        {line.depth > 0 ? '└' : ''}
      </span>
      <b className="font-medium whitespace-nowrap">{line.name}</b>
      {line.chip === null ? null : <StatusBadge chip={line.chip} />}
    </span>
    <span className="text-right font-mono text-small text-dim">
      {formatUsageTokens(line.tokens)}
    </span>
    <span className="text-right font-mono text-small text-dim">{formatUsageSecs(line.secs)}</span>
    <LineFindings name={line.name} findings={line.findings} className="col-span-full pt-1 pb-0.5" />
  </li>
);

/** What an open card holds: its lines under their headings, or the line saying why it has none. */
const CardOpen = ({
  open,
  scope,
}: {
  readonly open: ExpandableRow;
  /** What the open cards' details are read for. */
  readonly scope: UsageScope;
}): ReactElement => {
  const expansion = useExpansion(open, scope);
  if (expansion.phase !== 'ready') {
    return (
      <div className="px-3.5 pb-3 text-label text-dim">
        <LiveRegion role="status" className="flex items-center gap-2">
          {expansion.phase === 'loading' ? <LoadingLine name={open.row.name} /> : null}
        </LiveRegion>
        <LiveRegion role="alert" className="grid justify-items-start gap-2">
          {expansion.phase === 'failed' ? (
            <>
              {expansion.message}
              <button
                type="button"
                onClick={expansion.retry}
                className="min-h-10 cursor-pointer rounded-control border-0 bg-surface-2 px-3 text-label text-fg"
              >
                Try again
              </button>
            </>
          ) : null}
        </LiveRegion>
      </div>
    );
  }
  return (
    <div className="grid gap-0.5 px-3.5 pb-3">
      {expansion.sections.map((section) => (
        <div key={section.head ?? 'lines'} className="grid">
          {section.head === null ? null : (
            <h4 className="m-0 pt-2 pb-1 font-mono text-micro leading-none font-medium tracking-[0.06em] text-faint uppercase">
              {section.head}
            </h4>
          )}
          <ul className="m-0 grid list-none p-0">
            {section.lines.map((line) => (
              <CardLine key={line.key} line={line} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
};

export interface CardEntry {
  readonly card: CardModel;
  /** What the card expands into; null for an agent's card, which opens its detail instead. */
  readonly expand: ExpandableRow | null;
}

/** A card: one button for the whole row, with its figures as the button's description. */
const CardItem = ({
  entry: { card, expand },
  open,
  onActivate,
  scope,
}: {
  readonly entry: CardEntry;
  readonly open: boolean;
  readonly onActivate: (key: string) => void;
  readonly scope: UsageScope;
}): ReactElement => {
  const figuresId = useId();
  const modelId = useId();
  const statusId = useId();
  // the chips beside the name are part of what the card says, so they come first in its description
  const described = [
    card.agent === null ? null : modelId,
    card.chip === null ? null : statusId,
    figuresId,
  ]
    .filter((id) => id !== null)
    .join(' ');
  return (
    <li className="border-b border-line">
      <button
        type="button"
        {...(expand === null
          ? {
              'aria-label': `${card.name}, open details`,
              'aria-describedby': described,
              'data-agent-row': card.key,
            }
          : { 'aria-expanded': open })}
        onClick={() => onActivate(card.key)}
        className="grid w-full cursor-pointer gap-2 border-0 bg-transparent px-3.5 py-3 text-left text-ui text-fg"
      >
        <span className="flex min-w-0 items-center gap-2">
          {expand === null ? null : <Chevron open={open} />}
          <b className="min-w-0 truncate font-medium">{card.name}</b>
          {card.agent === null ? null : (
            <span id={modelId} className="contents">
              <ModelChip row={card.agent} />
            </span>
          )}
          <span className="flex-1" />
          {card.chip === null ? null : (
            <span id={statusId} className="contents">
              <StatusBadge chip={card.chip} />
            </span>
          )}
        </span>
        <span id={figuresId} className="contents">
          <Figures figures={card.figures} className="grid-cols-3" />
          {card.reviewer === null ? null : (
            <Figures
              figures={card.reviewer}
              className="grid-cols-4 border-t border-dashed border-line pt-2"
            />
          )}
        </span>
      </button>
      {open && expand !== null ? <CardOpen open={expand} scope={scope} /> : null}
    </li>
  );
};

interface LensCardsProps {
  /** The list's accessible name: the lens. */
  readonly label: string;
  readonly sortOptions: ReadonlyArray<SortOption>;
  readonly sort: SortState;
  readonly onSortChange: (sort: SortState) => void;
  readonly entries: ReadonlyArray<CardEntry>;
  /** Says why the list is empty. */
  readonly emptyText: string;
  readonly outside: CardModel | null;
  readonly openKeys: ReadonlySet<string>;
  /** A tap on a card: expand it, or open the agent. */
  readonly onActivate: (key: string) => void;
  /** What the open cards' details are read for. */
  readonly scope: UsageScope;
}

export const LensCards = ({
  label,
  sortOptions,
  sort,
  onSortChange,
  entries,
  emptyText,
  outside,
  openKeys,
  onActivate,
  scope,
}: LensCardsProps): ReactElement => (
  <>
    <SortRow options={sortOptions} sort={sort} onSortChange={onSortChange} />
    <ul aria-label={label} className="m-0 grid list-none p-0">
      {entries.length === 0 ? (
        <li aria-hidden="true" className="px-[18px] py-10 text-center text-ui text-dim">
          {emptyText}
        </li>
      ) : null}
      {entries.map((entry) => (
        <CardItem
          key={entry.card.key}
          entry={entry}
          open={openKeys.has(entry.card.key)}
          onActivate={onActivate}
          scope={scope}
        />
      ))}
      {outside === null ? null : (
        <li className="grid gap-2 px-3.5 py-3 text-ui text-dim">
          <b className="font-medium">{outside.name}</b>
          <Figures figures={outside.figures} className="grid-cols-3" />
        </li>
      )}
    </ul>
    <EmptyAnnouncement text={entries.length === 0 ? emptyText : null} />
  </>
);
