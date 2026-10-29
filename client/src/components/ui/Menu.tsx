import * as RadixPopover from '@radix-ui/react-popover';
import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';

/** The floating surface a menu or a picker's list sits on: a hairline ring, no shadow. */
export const menuSurface = 'rounded-control bg-surface-2 p-1 ring-1 ring-line';

/** One row of a menu or picker list; the caller sets its columns (mark, label, detail). */
export const menuRow =
  'grid w-full cursor-pointer items-center gap-2.5 rounded-control border-0 bg-transparent px-2 py-[7px] text-left text-row leading-none';

export interface MenuItem {
  readonly label: ReactNode;
  /** Right-aligned and faint, such as where a role is used. */
  readonly detail?: ReactNode;
  /** A tick in the mark column for an option already in effect. */
  readonly checked?: boolean;
  /** `create` marks a "new …" row with a green plus; `danger` a destructive one in red. */
  readonly tone?: 'create' | 'danger';
  readonly onSelect: () => void;
}

interface MenuProps {
  /** The one button that opens the menu. */
  readonly trigger: ReactElement;
  readonly items: ReadonlyArray<MenuItem>;
  /** Names the menu for screen readers. */
  readonly 'aria-label': string;
  /** A faint line under the items. */
  readonly hint?: ReactNode;
}

const mark = (item: MenuItem): ReactNode => {
  if (item.tone === 'create') {
    return <Icon name="plus" size={13} className="text-ok" />;
  }
  return item.checked === true ? <Icon name="check" size={13} className="text-acc" /> : null;
};

/**
 * A list of actions or options that opens from a button. The arrow keys move between items and
 * Escape closes it, returning focus to the button.
 */
export const Menu = ({ trigger, items, hint, ...rest }: MenuProps): ReactElement => {
  const [open, setOpen] = useState(false);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const index = buttons.indexOf(document.activeElement as HTMLElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    buttons[(index + step + buttons.length) % buttons.length]?.focus();
  };
  return (
    <RadixPopover.Root open={open} onOpenChange={setOpen}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          role="menu"
          aria-label={rest['aria-label']}
          align="start"
          sideOffset={4}
          onKeyDown={onKeyDown}
          className={cx(menuSurface, 'z-30 w-[380px] max-w-[calc(100vw-32px)]')}
        >
          {items.map((item, index) => (
            <button
              key={index}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className={cx(
                menuRow,
                'grid-cols-[16px_1fr_auto] hover:bg-hover focus:bg-hover focus:outline-none',
                item.tone === 'danger' && 'text-crit',
              )}
            >
              <span className="grid place-items-center">{mark(item)}</span>
              <span className={cx(item.checked === true && 'text-acc')}>{item.label}</span>
              <span className="text-small text-faint">{item.detail}</span>
            </button>
          ))}
          {hint === undefined ? null : (
            <div className="mt-1 border-t border-line px-2 pt-1.5 pb-1 text-meta text-faint">
              {hint}
            </div>
          )}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};
