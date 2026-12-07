import * as RadixSelect from '@radix-ui/react-select';
import type { KeyboardEvent, PointerEvent, ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';
import { fieldSurface } from './TextInput';

export interface SelectOption {
  /** Must not be empty: Radix reserves the empty string for "no selection". */
  readonly value: string;
  readonly label: string;
  /** A dim word after the label, in the menu and in the closed select ("default"). */
  readonly note?: string;
}

interface SelectProps {
  readonly options: ReadonlyArray<SelectOption>;
  readonly value: string | undefined;
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string;
  readonly id?: string;
  /** Names the select when no `<label htmlFor>` points at `id`. */
  readonly 'aria-label'?: string;
  readonly 'aria-invalid'?: boolean;
  /** The id of the line that explains the choice, such as its error. */
  readonly 'aria-describedby'?: string;
  readonly disabled?: boolean;
  /**
   * A save of the choice is on its way: the select keeps focus and says it is unavailable
   * (aria-disabled), but does not open or change until it is false again. `disabled` would drop
   * focus to the page.
   */
  readonly busy?: boolean;
  readonly className?: string;
  /**
   * Runs when the menu has closed and Radix is about to hand focus back to the select; call
   * `preventDefault` and focus something else to keep it from doing so (a field the choice opened).
   */
  readonly onCloseAutoFocus?: (event: Event) => void;
  /**
   * `field` fills its form row; `compact` is a page header's filter, as wide as its words, with a
   * dim word naming what it picks before the bold choice ("Project All").
   */
  readonly look?: 'field' | 'compact';
  /** The dim word before the choice in the compact look. */
  readonly lead?: ReactNode;
}

/** A pick-one menu for a short, fixed list. For a long or growing one, use Combobox. */
export const Select = ({
  options,
  value,
  onValueChange,
  placeholder = 'Select',
  busy = false,
  look = 'field',
  lead,
  className,
  onCloseAutoFocus,
  ...rest
}: SelectProps): ReactElement => (
  <RadixSelect.Root {...(value === undefined ? {} : { value })} onValueChange={onValueChange}>
    <RadixSelect.Trigger
      className={cx(
        look === 'field'
          ? cx(
              fieldSurface,
              'flex w-full min-w-0 items-center justify-between gap-2 border-0 px-3 py-[9px] text-left text-body leading-normal',
              // a choice the form refuses keeps a red edge, as a text field does (TextInput.tsx)
              'aria-invalid:ring-crit!',
            )
          : 'inline-flex items-center gap-[7px] rounded-control border-0 bg-surface px-2.5 py-[7px] text-label leading-none whitespace-nowrap text-dim ring-1 ring-control-edge ring-inset hover:bg-hover focus-visible:ring-acc',
        'disabled:opacity-40 aria-disabled:cursor-not-allowed data-[placeholder]:text-placeholder',
        className,
      )}
      {...rest}
      {...(busy
        ? {
            'aria-disabled': true,
            // Radix opens on these unless they are prevented; Tab still leaves
            onPointerDown: (event: PointerEvent<HTMLButtonElement>) => event.preventDefault(),
            onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
              if (event.key !== 'Tab') {
                event.preventDefault();
              }
            },
          }
        : {})}
    >
      {lead === undefined ? null : <span>{lead}</span>}
      {look === 'compact' ? (
        <span className="font-medium text-fg">
          <RadixSelect.Value placeholder={placeholder} />
        </span>
      ) : (
        // Radix ignores a className on Value, so the span that clips a long name wraps it
        <span className="min-w-0 truncate">
          <RadixSelect.Value placeholder={placeholder} />
        </span>
      )}
      <RadixSelect.Icon className="flex-none text-dim">
        <Icon name="chevron" size={look === 'compact' ? 13 : 16} className="rotate-90" />
      </RadixSelect.Icon>
    </RadixSelect.Trigger>
    <RadixSelect.Portal>
      <RadixSelect.Content
        position="popper"
        sideOffset={4}
        collisionPadding={8}
        {...(onCloseAutoFocus === undefined ? {} : { onCloseAutoFocus })}
        className={cx(
          // the content is a flex column, so a capped height makes its viewport scroll
          'z-30 max-h-[var(--radix-select-content-available-height)] rounded-control bg-surface-2 p-1 ring-1 ring-line',
          look === 'field'
            ? 'w-[var(--radix-select-trigger-width)]'
            : 'min-w-[var(--radix-select-trigger-width)]',
        )}
      >
        <RadixSelect.Viewport>
          {options.map((option) => (
            <RadixSelect.Item
              key={option.value}
              value={option.value}
              className="flex cursor-pointer items-center justify-between gap-2.5 rounded-control px-2 py-[7px] text-row leading-none outline-none data-[highlighted]:bg-hover data-[state=checked]:text-acc [&>span:first-child]:min-w-0 [&>span:first-child]:[overflow-wrap:anywhere]"
            >
              <RadixSelect.ItemText>
                {option.label}
                {option.note === undefined ? null : (
                  <span className="ml-1.5 text-label text-dim">{option.note}</span>
                )}
              </RadixSelect.ItemText>
              <RadixSelect.ItemIndicator>
                <Icon name="check" size={13} />
              </RadixSelect.ItemIndicator>
            </RadixSelect.Item>
          ))}
        </RadixSelect.Viewport>
      </RadixSelect.Content>
    </RadixSelect.Portal>
  </RadixSelect.Root>
);
