import type { CSSProperties, KeyboardEvent, ReactElement, ReactNode } from 'react';
import { createContext, useContext, useId, useRef, useState } from 'react';

import { clamp } from '@/lib/clamp';
import { cx } from '@/lib/cx';

import type { CheckState } from './Checkbox';
import { CheckMark } from './Checkbox';
import { Icon } from './Icon';
import { ItemId } from './ItemId';
import { meterWarnFrom } from './Meter';

/*
 * The sidebar row family (the library's agents, rules and runbooks, the session list, the inbox,
 * the agent tree): two lines in a list the user picks from. One listbox pattern for all of them:
 * the list holds focus, the arrow keys move a highlight through the rows (aria-activedescendant),
 * and Enter or Space picks the highlighted row. In a multi-select list the row is the control and
 * its box only shows the state, so nothing interactive sits inside an option.
 */

interface ListBoxState {
  readonly activeId: string | null;
  readonly setActiveId: (id: string) => void;
}

const ListBoxContext = createContext<ListBoxState | null>(null);

interface ListBoxProps {
  /** Names the list for screen readers, such as "Agents". */
  readonly 'aria-label': string;
  /** Rows carry checkboxes and several can be picked at once. */
  readonly multiselectable?: boolean;
  readonly scrolls?: boolean;
  readonly children: ReactNode;
  readonly className?: string;
}

const moveKeys: Record<string, (index: number, last: number) => number> = {
  ArrowDown: (index, last) => Math.min(index + 1, last),
  ArrowUp: (index) => Math.max(index - 1, 0),
  Home: () => 0,
  End: (_index, last) => last,
};

/** The scrolling list that holds ListItems and moves the keyboard highlight between them. */
export const ListBox = ({
  multiselectable = false,
  scrolls = true,
  children,
  className,
  ...rest
}: ListBoxProps): ReactElement => {
  const [activeId, setActiveId] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const options = (): Array<HTMLElement> => {
    const list = ref.current;
    return list === null ? [] : [...list.querySelectorAll<HTMLElement>('[role="option"]')];
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const all = options();
    const index = all.findIndex((option) => option.id === activeId);
    const move = moveKeys[event.key];
    if (move !== undefined && all.length > 0) {
      event.preventDefault();
      const next = all[index < 0 ? 0 : move(index, all.length - 1)];
      if (next !== undefined) {
        setActiveId(next.id);
        next.scrollIntoView({ block: 'nearest' });
      }
    } else if ((event.key === 'Enter' || event.key === ' ') && index >= 0) {
      event.preventDefault();
      all[index]?.click();
    }
  };
  return (
    <ListBoxContext.Provider value={{ activeId, setActiveId }}>
      <div
        ref={ref}
        role="listbox"
        tabIndex={0}
        aria-label={rest['aria-label']}
        aria-multiselectable={multiselectable || undefined}
        {...(activeId === null ? {} : { 'aria-activedescendant': activeId })}
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          // landing on the list highlights the selected row, else the first
          if (event.target === event.currentTarget && activeId === null) {
            const all = options();
            const start = all.find((option) => option.getAttribute('aria-selected') === 'true');
            const first = start ?? all[0];
            if (first !== undefined) {
              setActiveId(first.id);
            }
          }
        }}
        className={cx(
          'group/listbox grid content-start outline-none',
          scrolls && 'min-h-0 flex-1 overflow-auto',
          className,
        )}
      >
        {children}
      </div>
    </ListBoxContext.Provider>
  );
};

interface ListItemProps {
  /** The first line: the item's name. */
  readonly title: ReactNode;
  /** The second line, dim: a description or meta such as "opus · high". */
  readonly meta?: ReactNode;
  /** The item's id, first on the second line, before `meta`: a number, or a UUID in short form. */
  readonly itemId?: number | string;
  /** A third line in the mono face, such as a session's "62% · 124k / 200k". */
  readonly footer?: ReactNode;
  /** Before the title: a status dot, a trigger tag. Ignored when `checked` is set. */
  readonly leading?: ReactNode;
  readonly leadingAfterBox?: boolean;
  /** After the title, right-aligned: a count, a time, a chip. */
  readonly trailing?: ReactNode;
  /** Marks the row the page is showing (single select), or a picked row (multi-select). */
  readonly selected?: boolean;
  /** Multi-select: the row's box. Set it on every row of a multiselectable ListBox. */
  readonly checked?: CheckState;
  /** Done, idle or otherwise in the background: the whole row fades. */
  readonly dimmed?: boolean;
  /** A share in percent drawn as the row's bottom edge, cyan, amber from 80%. */
  readonly progress?: number;
  /** Click, or Enter or Space while highlighted. In a multi-select list it flips the box. */
  readonly onSelect?: () => void;
  readonly disabledReason?: ReactNode;
  /**
   * How deep the row nests in a tree, as with an agent and the agents it dispatched: 1 and 2
   * indent the row and draw a corner line back to its parent. Rows are listed parent first.
   */
  readonly depth?: 0 | 1 | 2;
  /** Names the observer watching this row: a teal diamond in the indent gutter, a teal wash and a tooltip. */
  readonly watchedBy?: string | undefined;
}

/** The indent of each depth, and the corner line that joins a nested row to the one above it. */
const depthClasses = {
  0: 'ml-2',
  1: 'ml-[26px]',
  2: 'ml-11',
} as const;
const treeCorner =
  "relative before:absolute before:-top-1 before:-left-2.5 before:h-[22px] before:w-2 before:rounded-bl-[3px] before:border-b before:border-l before:border-line-solid before:content-['']";

/** A selected row is raised with a cyan edge; one an observer watches carries a teal wash. */
const rowTint = (selected: boolean, watched: boolean, disabled: boolean): string => {
  if (disabled) {
    return 'cursor-not-allowed';
  }
  if (selected) {
    return 'cursor-pointer rounded-l-none bg-hover shadow-[inset_2px_0_0_var(--color-acc)]';
  }
  return watched
    ? 'cursor-pointer bg-lane-teal/8 hover:bg-lane-teal/12'
    : 'cursor-pointer hover:bg-surface-2';
};

/** The row's bottom edge as a bar: a faint track with `share` percent lit, amber from 80%. */
const progressEdge = (share: number): CSSProperties => {
  const fill = `var(--color-${share >= meterWarnFrom ? 'warn' : 'acc'})`;
  const track = 'var(--color-surface-2)';
  return {
    backgroundImage: `linear-gradient(${fill}, ${fill}), linear-gradient(${track}, ${track})`,
    backgroundSize: `${share}% 2px, 100% 2px`,
    backgroundPosition: 'left bottom, left bottom',
    backgroundRepeat: 'no-repeat',
  };
};

/** A line under the title, lined up with the title rather than the leading mark. */
const SubLine = ({
  indented,
  className,
  children,
}: {
  readonly indented: boolean;
  readonly className: string;
  readonly children: ReactNode;
}): ReactElement => (
  <span className={cx(className, indented ? 'col-[2/-1]' : 'col-[1/-1]')}>{children}</span>
);

/** The second line: the id first, then the meta; none when the row has neither. */
const MetaLine = ({
  indented,
  itemId,
  meta,
}: {
  readonly indented: boolean;
  readonly itemId: number | string | undefined;
  readonly meta: ReactNode;
}): ReactElement | null =>
  meta === undefined && itemId === undefined ? null : (
    <SubLine indented={indented} className="truncate text-small leading-[1.25] text-dim">
      {itemId === undefined ? null : <ItemId id={itemId} />}
      {itemId === undefined || meta === undefined ? null : ' '}
      {meta}
    </SubLine>
  );

/** The teal diamond in a row's indent gutter: an observer watches this row's agent. */
const WatchDiamond = ({ watched }: { readonly watched: boolean }): ReactElement | null =>
  watched ? (
    <span
      aria-hidden="true"
      className="absolute top-[14px] left-[3px] size-[7px] rotate-45 bg-lane-teal"
    />
  ) : null;

const leadOf = (
  checked: CheckState | undefined,
  hatched: boolean,
  leadingAfterBox: boolean,
  leading: ReactNode,
): ReactNode => {
  if (checked === undefined) {
    return leading;
  }
  const box = <CheckMark checked={checked} hatched={hatched} />;
  return leadingAfterBox ? (
    <span className="flex items-center gap-2">
      {box}
      {leading}
    </span>
  ) : (
    box
  );
};

/** One two-line row of a sidebar list, inside a ListBox. */
export const ListItem = ({
  title,
  meta,
  itemId,
  footer,
  leading,
  leadingAfterBox = false,
  trailing,
  selected = false,
  checked,
  dimmed = false,
  progress,
  onSelect,
  disabledReason,
  depth = 0,
  watchedBy,
}: ListItemProps): ReactElement => {
  const id = useId();
  const listBox = useContext(ListBoxContext);
  const active = listBox?.activeId === id;
  const disabled = disabledReason !== undefined;
  const lead = leadOf(checked, disabled, leadingAfterBox, leading);
  const hasLead = lead !== undefined && lead !== null;
  const share = progress === undefined ? null : clamp(progress, 0, 100);
  return (
    <div
      id={id}
      role="option"
      aria-selected={checked === undefined ? selected : checked === true}
      {...(disabled ? { 'aria-disabled': true } : {})}
      onClick={() => {
        listBox?.setActiveId(id);
        if (!disabled) {
          onSelect?.();
        }
      }}
      style={share === null ? undefined : progressEdge(share)}
      {...(watchedBy === undefined ? {} : { title: `Watched by ${watchedBy}` })}
      className={cx(
        'group/row relative mr-2 grid items-center gap-x-2.5 gap-y-[5px] rounded-control px-2.5 pt-[9px]',
        hasLead ? 'grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)_auto]',
        share === null ? 'pb-[9px]' : 'rounded-b-none pb-2.5',
        rowTint(selected, watchedBy !== undefined, disabled),
        depthClasses[depth],
        depth > 0 && treeCorner,
        dimmed && 'opacity-55',
        active &&
          'group-focus-visible/listbox:outline-1 group-focus-visible/listbox:-outline-offset-1 group-focus-visible/listbox:outline-acc-edge',
      )}
    >
      <WatchDiamond watched={watchedBy !== undefined} />
      {hasLead ? <span className="flex items-center">{lead}</span> : null}
      <span className="truncate text-body leading-[1.2] font-medium text-fg">{title}</span>
      <span className="justify-self-end font-mono text-meta leading-none text-dim">{trailing}</span>
      <MetaLine indented={hasLead} itemId={itemId} meta={meta} />
      {disabled ? (
        <SubLine
          indented={hasLead}
          className="flex items-start gap-1 text-small leading-[1.3] text-warn"
        >
          <Icon name="warn" size={12} className="mt-px flex-none" />
          <span>{disabledReason}</span>
        </SubLine>
      ) : null}
      {footer === undefined ? null : (
        <SubLine indented={hasLead} className="font-mono text-meta leading-none text-faint">
          {footer}
        </SubLine>
      )}
    </div>
  );
};
