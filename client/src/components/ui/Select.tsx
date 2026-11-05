import * as RadixSelect from '@radix-ui/react-select';
import type { KeyboardEvent, PointerEvent, ReactElement } from 'react';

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
  readonly disabled?: boolean;
  /**
   * A save of the choice is on its way: the select keeps focus and says it is unavailable
   * (aria-disabled), but does not open or change until it is false again. `disabled` would drop
   * focus to the page.
   */
  readonly busy?: boolean;
  readonly className?: string;
}

/** A pick-one menu for a short, fixed list. For a long or growing one, use Combobox. */
export const Select = ({
  options,
  value,
  onValueChange,
  placeholder = 'Select',
  busy = false,
  className,
  ...rest
}: SelectProps): ReactElement => (
  <RadixSelect.Root {...(value === undefined ? {} : { value })} onValueChange={onValueChange}>
    <RadixSelect.Trigger
      className={cx(
        fieldSurface,
        'flex w-full items-center justify-between gap-2 border-0 px-3 py-[9px] text-left text-body leading-normal',
        'disabled:opacity-40 aria-disabled:cursor-not-allowed data-[placeholder]:text-faint',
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
      <RadixSelect.Value placeholder={placeholder} />
      <RadixSelect.Icon className="text-dim">
        <Icon name="chevron" size={16} className="rotate-90" />
      </RadixSelect.Icon>
    </RadixSelect.Trigger>
    <RadixSelect.Portal>
      <RadixSelect.Content
        position="popper"
        sideOffset={4}
        className="z-30 w-[var(--radix-select-trigger-width)] rounded-control bg-surface-2 p-1 ring-1 ring-line"
      >
        <RadixSelect.Viewport>
          {options.map((option) => (
            <RadixSelect.Item
              key={option.value}
              value={option.value}
              className="flex cursor-pointer items-center justify-between gap-2.5 rounded-control px-2 py-[7px] text-row leading-none outline-none data-[highlighted]:bg-hover data-[state=checked]:text-acc"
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
