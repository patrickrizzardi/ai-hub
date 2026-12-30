import type { KeyboardEvent, ReactElement, RefObject } from 'react';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { Kbd } from '@/components/ui/Kbd';
import { SearchBox } from '@/components/ui/SearchBox';
import { clamp } from '@/lib/clamp';
import { cx } from '@/lib/cx';

import type { PointFilter } from './listRows';
import { countPoints, filterPoints, listRows } from './listRows';
import type { ContentsPoint, PointKind } from './points';
import type { ContentsModel } from './useContentsModel';
import { useCurrentPoint } from './useCurrentPoint';
import { useListWindow } from './useListWindow';

const groupHeight = 28;
const rowHeight = 32;
/** A phone's row is a touch target. */
const phoneRowHeight = 44;

const markOf: Record<PointKind, string> = { you: 'YOU', h1: 'H1', h2: 'H2' };

const filters: ReadonlyArray<{ readonly value: PointFilter; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'you', label: 'Yours' },
  { value: 'headings', label: 'Headings' },
];

const Chip = ({
  on,
  count,
  onPick,
  children,
}: {
  readonly on: boolean;
  readonly count: number;
  readonly onPick: () => void;
  readonly children: string;
}): ReactElement => (
  <button
    type="button"
    aria-pressed={on}
    onClick={onPick}
    className={cx(
      'cursor-pointer rounded-chip border-0 px-2 py-[5px] text-small leading-none ring-1 ring-inset',
      on ? 'bg-acc-soft text-acc ring-acc-edge' : 'bg-surface text-dim ring-line hover:text-fg',
    )}
  >
    {children} <span className="font-mono">{count}</span>
  </button>
);

const PointOption = ({
  point,
  id,
  position,
  of,
  here,
  active,
  phone,
  onChoose,
  onHover,
}: {
  readonly point: ContentsPoint;
  readonly id: string;
  readonly position: number;
  readonly of: number;
  readonly here: boolean;
  readonly active: boolean;
  readonly phone: boolean;
  readonly onChoose: (point: ContentsPoint) => void;
  readonly onHover: (point: ContentsPoint) => void;
}): ReactElement => (
  <div
    id={id}
    role="option"
    aria-selected={active}
    aria-posinset={position}
    aria-setsize={of}
    aria-current={here ? 'location' : undefined}
    onClick={() => onChoose(point)}
    onMouseMove={() => onHover(point)}
    className={cx(
      'grid cursor-pointer grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-1.5 px-3 text-label',
      phone ? 'h-11' : 'h-8',
      active && 'bg-hover',
      here && 'shadow-[inset_2px_0_0_var(--color-acc)]',
    )}
  >
    <span
      className={cx(
        'text-center font-mono text-[10px]',
        point.kind === 'you' ? 'text-acc' : 'text-dim',
      )}
    >
      {markOf[point.kind]}
    </span>
    <span
      className={cx(
        'truncate',
        point.kind === 'h1' && 'pl-2 text-prose',
        point.kind === 'h2' && 'pl-5 text-dim',
      )}
    >
      {point.text}
    </span>
    <span className="text-center">{active && !phone ? <Kbd>↵</Kbd> : null}</span>
  </div>
);

const GroupLine = ({
  label,
  first,
}: {
  readonly label: string;
  readonly first: boolean;
}): ReactElement => (
  <div
    aria-hidden="true"
    className={cx(
      'flex h-7 items-end px-3 pb-1 text-[11px] leading-none text-dim',
      !first && 'border-t border-line',
    )}
  >
    {label}
  </div>
);

interface ContentsPanelProps {
  readonly model: ContentsModel;
  /** Called after a point is chosen, to close what holds the panel. */
  readonly onChosen: () => void;
  readonly phone: boolean;
  /** Where the search field lands, so the surface can put focus there as it opens. */
  readonly searchRef: RefObject<HTMLInputElement | null>;
}

/**
 * The Contents menu's body: search, the All / Yours / Headings chips, and the points grouped by the
 * turn of yours that asked for them, windowed so any number of points costs one screenful. It opens
 * scrolled to the reader's place. The search field drives the list (up and down move, Enter jumps).
 */
export const ContentsPanel = ({
  model,
  onChosen,
  phone,
  searchRef,
}: ContentsPanelProps): ReactElement => {
  const listId = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<PointFilter>('all');
  const [picked, setPicked] = useState<string | null>(null);
  const here = useCurrentPoint(model);
  const counts = useMemo(() => countPoints(model.points), [model.points]);
  const shown = useMemo(
    () => filterPoints(model.points, filter, query),
    [model.points, filter, query],
  );
  const positions = useMemo(
    () => new Map(shown.map((point, index) => [point.key, index + 1])),
    [shown],
  );
  const rows = useMemo(() => listRows(shown, here?.point.turn ?? null), [shown, here?.point.turn]);
  const pointHeight = phone ? phoneRowHeight : rowHeight;
  const sizes = useMemo(
    () => rows.map((row) => (row.type === 'group' ? groupHeight : pointHeight)),
    [rows, pointHeight],
  );
  const { range, before, after, onScroll, scrollToIndex } = useListWindow(sizes, scroller);

  // the cursor: what the arrow keys moved to, else where the reader is, else the first point
  const activeKey =
    [picked, here?.point.key].find((key) => shown.some((point) => point.key === key)) ??
    shown[0]?.key;
  const rowIndexOf = (key: string | undefined): number => rows.findIndex((row) => row.key === key);

  // opens at the reader's place
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (!opened.current) {
      opened.current = true;
      scrollToIndex(rowIndexOf(here?.point.key));
    }
  });

  const choose = (point: ContentsPoint): void => {
    onChosen();
    model.jump(point);
  };
  const move = (step: number): void => {
    const keys = shown.map((point) => point.key);
    const index = keys.indexOf(activeKey ?? '');
    const next = shown[clamp(index + step, 0, keys.length - 1)];
    if (next !== undefined) {
      setPicked(next.key);
      scrollToIndex(rowIndexOf(next.key), 'nearest');
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const active = shown.find((point) => point.key === activeKey);
      if (active !== undefined) {
        choose(active);
      }
    }
  };

  const optionId = (key: string): string => `${listId}-${key}`;
  const visible = rows.slice(range.start, range.end);
  return (
    <>
      <div className="flex-none px-3 pt-2.5 pb-2">
        <SearchBox
          ref={searchRef}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-label="Find a message or heading"
          {...(activeKey === undefined ? {} : { 'aria-activedescendant': optionId(activeKey) })}
          placeholder="Find a message or heading"
          value={query}
          onValueChange={(next) => {
            setQuery(next);
            setPicked(null);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="flex flex-none gap-1.5 px-3 pb-2.5">
        {filters
          .filter(({ value }) => value !== 'headings' || counts.headings > 0)
          .map(({ value, label }) => (
            <Chip
              key={value}
              on={filter === value}
              count={counts[value]}
              onPick={() => {
                setFilter(value);
                setPicked(null);
              }}
            >
              {label}
            </Chip>
          ))}
      </div>
      {shown.length === 0 ? (
        <p className="m-0 border-t border-line px-3 py-4 text-label text-dim">
          Nothing matches “{query.trim()}”.
        </p>
      ) : (
        <div
          id={listId}
          ref={scroller}
          role="listbox"
          aria-label="Session contents"
          onScroll={onScroll}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <div aria-hidden="true" style={{ height: before }} />
          {visible.map((row) =>
            row.type === 'group' ? (
              <GroupLine key={row.key} label={row.label} first={row === rows[0]} />
            ) : (
              <PointOption
                key={row.key}
                point={row.point}
                id={optionId(row.key)}
                position={positions.get(row.key) ?? 0}
                of={shown.length}
                here={row.key === here?.point.key}
                active={row.key === activeKey}
                phone={phone}
                onChoose={choose}
                onHover={(point) => setPicked(point.key)}
              />
            ),
          )}
          <div aria-hidden="true" style={{ height: after }} />
        </div>
      )}
      {phone ? null : (
        <div className="flex flex-none gap-3 border-t border-line px-3 py-2 text-meta leading-none text-dim">
          <span>
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> move
          </span>
          <span>
            <Kbd>↵</Kbd> jump
          </span>
          <span>
            <Kbd>Esc</Kbd> close
          </span>
        </div>
      )}
    </>
  );
};
