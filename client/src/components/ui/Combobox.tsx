import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useId, useState } from 'react';

import type { ComboboxOption, ComboboxRow } from '@/lib/combobox';
import { comboboxRows } from '@/lib/combobox';
import { cx } from '@/lib/cx';

import { Icon } from './Icon';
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
  readonly className?: string;
}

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
  className,
  ...rest
}: ComboboxProps): ReactElement => {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const rows = comboboxRows(options, query, onCreate !== undefined);
  const active = Math.min(activeIndex, Math.max(rows.length - 1, 0));
  const optionId = (index: number): string => `${listId}-${index}`;

  const pick = (row: ComboboxRow | undefined): void => {
    if (row === undefined) {
      return;
    }
    if (row.kind === 'option') {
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
          open && 'ring-acc-edge',
          'flex items-center gap-2 px-2.5 py-[7px]',
        )}
      >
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
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-ui leading-normal text-fg outline-none placeholder:text-faint"
          {...rest}
        />
      </div>
      {open ? (
        <div
          id={listId}
          role="listbox"
          aria-label={rest['aria-label']}
          className="absolute top-[calc(100%+4px)] left-0 z-30 max-h-60 w-full min-w-[260px] overflow-auto rounded-control bg-surface-2 p-1 ring-1 ring-line"
          // keep focus in the input while a row is pressed
          onMouseDown={(event) => event.preventDefault()}
        >
          {rows.length === 0 ? (
            <div className="px-2 py-[7px] text-ui text-faint">No matches</div>
          ) : (
            rows.map((row, index) => (
              <div
                key={rowKey(row)}
                id={optionId(index)}
                role="option"
                aria-selected={row.kind === 'option' && selected.includes(row.option.value)}
                onClick={() => pick(row)}
                onMouseEnter={() => setActiveIndex(index)}
                className={cx(
                  'grid cursor-pointer grid-cols-[16px_1fr_auto] items-center gap-2.5 rounded-control px-2 py-[7px] text-row leading-none',
                  index === active && 'bg-hover',
                )}
              >
                {row.kind === 'option' ? (
                  <>
                    <span className="text-acc">
                      {selected.includes(row.option.value) ? <Icon name="check" size={13} /> : null}
                    </span>
                    <span className={cx(selected.includes(row.option.value) && 'text-acc')}>
                      {row.option.label}
                    </span>
                    <span className="text-small text-faint">{row.option.detail}</span>
                  </>
                ) : (
                  <>
                    <span className="text-ok">
                      <Icon name="plus" size={13} />
                    </span>
                    <span>
                      Create <b className="font-semibold">{row.name}</b>
                    </span>
                    <span />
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
