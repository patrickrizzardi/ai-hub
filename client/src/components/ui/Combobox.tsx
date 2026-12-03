import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import type { ComboboxOption, ComboboxRow } from '@/lib/combobox';
import { comboboxRows } from '@/lib/combobox';
import { cx } from '@/lib/cx';
import { useViewportFit } from '@/lib/useViewportFit';

import { Icon } from './Icon';
import { menuRow, menuSurface } from './Menu';
import { NoteTag } from './NoteTag';
import { fieldSurface } from './TextInput';

interface ComboboxProps {
  readonly options: ReadonlyArray<ComboboxOption>;
  /** Values already chosen: shown ticked in the list. */
  readonly selected?: ReadonlyArray<string>;
  readonly onSelect: (value: string) => void;
  /** Set to offer a "Create <name>" row for a name that does not exist yet. */
  readonly onCreate?: (name: string) => void;
  readonly placeholder?: string;
  /** Goes on the input, so a `<label htmlFor>` can name it. */
  readonly id?: string;
  /** Names the field, since it has no visible label of its own. */
  readonly 'aria-label': string;
  /** A line under the list, such as "Pick an existing role or type a new name". */
  readonly hint?: ReactNode;
  /** What the create row names, as in "Create role “qa”"; plain "Create qa" without it. */
  readonly createNoun?: string;
  /** Context on the create row's right, such as "new, on nothing yet". */
  readonly createDetail?: string;
  /** What is already chosen, as chips, shown in the field before the input. */
  readonly chips?: ReactNode;
  /** What makes two names one when deciding whether to offer Create; letter case by default. */
  readonly nameKey?: (name: string) => string;
  /** Set to give each option a delete button; it deletes the option itself, not a choice. */
  readonly onDeleteOption?: (value: string) => void;
  /** Set to give each option a rename button beside its delete; it renames the option itself. */
  readonly onRenameOption?: (value: string) => void;
  /**
   * The options are places (projects, each with its path or address): the detail is mono on one
   * line, cut at 140px, and there is no tick column, since what is chosen is not listed.
   */
  readonly listsPlaces?: boolean;
  /** What the list says when there is nothing to show at all, instead of "No matches". */
  readonly emptyText?: string;
  readonly className?: string;
}

/** The list's own cap; the window's room can make it shorter (useViewportFit). */
const LIST_MAX_HEIGHT_PX = 240;

const optionColumns = [
  'grid-cols-[16px_minmax(0,1fr)_auto]',
  'grid-cols-[16px_minmax(0,1fr)_auto_20px]',
  'grid-cols-[16px_minmax(0,1fr)_auto_20px_20px]',
];

const rowKey = (row: ComboboxRow): string =>
  row.kind === 'option' ? `option:${row.option.value}` : 'create';

/**
 * A type-to-filter picker. Focusing it lists every option; typing narrows the list; a name that
 * does not exist yet gets a "Create" row when `onCreate` is given. Nothing can be free-typed into
 * the value: an entry only lands by picking a row.
 */
export const Combobox = ({
  options,
  selected = [],
  onSelect,
  onCreate,
  placeholder,
  hint,
  createNoun,
  createDetail,
  chips,
  nameKey,
  onDeleteOption,
  onRenameOption,
  emptyText,
  listsPlaces = false,
  className,
  ...rest
}: ComboboxProps): ReactElement => {
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const rows = comboboxRows(options, query, onCreate !== undefined, nameKey);
  const active = Math.min(activeIndex, Math.max(rows.length - 1, 0));
  const optionId = (index: number): string => `${listId}-${index}`;
  // one 20px slot after the detail for each per-option button
  const buttons = (onRenameOption === undefined ? 0 : 1) + (onDeleteOption === undefined ? 0 : 1);
  const rowColumns = listsPlaces
    ? 'grid-cols-[minmax(0,1fr)_auto]'
    : (optionColumns[buttons] ?? optionColumns[0]);

  const listPlacement = useViewportFit(root, list, open, { cap: LIST_MAX_HEIGHT_PX });

  // the focus stays in the input, so the browser never scrolls the highlighted row into view
  const activeId = optionId(active);
  useEffect(() => {
    if (open) {
      document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeId]);

  const pick = (row: ComboboxRow | undefined): void => {
    if (row === undefined) {
      return;
    }
    if (row.kind === 'option') {
      if (row.option.unavailable !== undefined) {
        return;
      }
      onSelect(row.option.value);
    } else {
      onCreate?.(row.name);
    }
    setQuery('');
    setActiveIndex(0);
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((Math.max(rows.length, 1) + active + step) % Math.max(rows.length, 1));
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      pick(rows[active]);
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div
      ref={root}
      className={cx('relative', className)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      <div
        className={cx(
          fieldSurface,
          open && 'ring-acc',
          'flex min-h-9 flex-wrap items-center gap-1.5 px-2 py-1.5',
        )}
      >
        {chips}
        <input
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          {...(open && rows.length > 0 ? { 'aria-activedescendant': optionId(active) } : {})}
          value={query}
          placeholder={placeholder}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          className="min-w-[120px] flex-1 border-0 bg-transparent px-1 py-0.5 text-ui leading-normal text-fg outline-none placeholder:text-placeholder"
          {...rest}
        />
      </div>
      {open ? (
        <div
          id={listId}
          ref={list}
          role="listbox"
          aria-label={rest['aria-label']}
          className={cx(
            menuSurface,
            'absolute left-0 z-30 w-[380px] max-w-full min-w-[260px] overflow-auto',
          )}
          style={listPlacement}
          // keep focus in the input while a row is pressed
          onMouseDown={(event) => event.preventDefault()}
        >
          {rows.length === 0 ? (
            <div className="px-2 py-[7px] text-ui text-faint">
              {query === '' && emptyText !== undefined ? emptyText : 'No matches'}
            </div>
          ) : (
            rows.map((row, index) => (
              <div
                key={rowKey(row)}
                id={optionId(index)}
                role="option"
                aria-selected={row.kind === 'option' && selected.includes(row.option.value)}
                {...(row.kind === 'option' && row.option.unavailable !== undefined
                  ? { 'aria-disabled': true }
                  : {})}
                onClick={() => pick(row)}
                onMouseEnter={() => setActiveIndex(index)}
                className={cx(
                  menuRow,
                  rowColumns,
                  index === active && 'bg-hover',
                  row.kind === 'option' &&
                    row.option.unavailable !== undefined &&
                    'cursor-not-allowed! text-faint',
                )}
              >
                {row.kind === 'option' ? (
                  <>
                    {listsPlaces ? null : (
                      <span className="text-acc">
                        {selected.includes(row.option.value) ? (
                          <Icon name="check" size={13} />
                        ) : null}
                      </span>
                    )}
                    <span
                      className={cx(
                        listsPlaces && 'min-w-0 truncate',
                        selected.includes(row.option.value) && 'text-acc',
                      )}
                    >
                      {row.option.label}
                    </span>
                    {row.option.unavailable === undefined ? (
                      <span
                        title={listsPlaces ? row.option.detail : undefined}
                        className={cx(
                          'text-small text-dim',
                          listsPlaces && 'max-w-[140px] truncate font-mono text-meta',
                        )}
                      >
                        {row.option.detail}
                      </span>
                    ) : (
                      <NoteTag tone="outline" tip={row.option.unavailable.tip}>
                        {row.option.unavailable.note}
                      </NoteTag>
                    )}
                    {onRenameOption === undefined ? null : (
                      <button
                        type="button"
                        aria-label={`Rename ${createNoun ?? ''} ${row.option.label}`.replace(
                          /\s+/g,
                          ' ',
                        )}
                        onClick={(event) => {
                          event.stopPropagation();
                          setOpen(false);
                          onRenameOption(row.option.value);
                        }}
                        className="grid size-5 place-items-center rounded-control border-0 bg-transparent p-0 text-faint hover:bg-surface-2 hover:text-fg"
                      >
                        <Icon name="edit" size={12} />
                      </button>
                    )}
                    {onDeleteOption === undefined ? null : (
                      <button
                        type="button"
                        aria-label={`Delete ${createNoun ?? ''} ${row.option.label}`.replace(
                          /\s+/g,
                          ' ',
                        )}
                        onClick={(event) => {
                          event.stopPropagation();
                          setOpen(false);
                          onDeleteOption(row.option.value);
                        }}
                        className="grid size-5 place-items-center rounded-control border-0 bg-transparent p-0 text-faint hover:bg-surface-2 hover:text-crit"
                      >
                        <Icon name="close" size={12} />
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <span className="text-ok">
                      <Icon name="plus" size={13} />
                    </span>
                    <span>
                      {createNoun === undefined ? (
                        <>
                          Create <b className="font-semibold">{row.name}</b>
                        </>
                      ) : (
                        <>
                          Create {createNoun} “<b className="font-semibold text-fg">{row.name}</b>”
                        </>
                      )}
                    </span>
                    <span className="text-small text-faint">{createDetail}</span>
                    {Array.from({ length: buttons }, (_, slot) => (
                      <span key={slot} />
                    ))}
                  </>
                )}
              </div>
            ))
          )}
          {hint === undefined ? null : (
            <div className="mt-1 border-t border-line px-2 pt-1.5 pb-1 text-meta text-faint">
              {hint}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};
