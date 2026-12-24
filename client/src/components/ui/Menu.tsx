import * as RadixPopover from '@radix-ui/react-popover';
import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useId, useState } from 'react';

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
  /** A divider above this item. */
  readonly separatorBefore?: boolean;
  /**
   * Choosing it leaves the menu open, for an action whose row says how it is going ("Signing
   * out…") until it is done.
   */
  readonly keepOpen?: boolean;
  /** The row is shown but choosing it does nothing, such as while its action is under way. */
  readonly busy?: boolean;
  /**
   * A second control that belongs to the row (a link out of it), laid out over the row by the
   * caller. It sits beside the row's button, since a button cannot hold a link, and carries
   * `data-menu-row-reach`: the left and right arrow keys move between the two, and the up and down
   * keys pass over it.
   */
  readonly reach?: ReactNode;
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
  /** Plain text above the items, outside the menu itself, such as who is signed in. */
  readonly header?: ReactNode;
  /** Which edge of the trigger the menu lines up with; `start` unless given. */
  readonly align?: 'start' | 'end';
  /** The surface's width as a class; 380px unless given. */
  readonly width?: string;
  /** Rows of plain actions with no column for a tick or a plus, such as the account menu's. */
  readonly plain?: boolean;
  /**
   * Each item's label fills its whole row, which the caller lays out; the row has no detail
   * column and shows a cyan inset ring while focused.
   */
  readonly filled?: boolean;
  /** Under the items, in `dim` text on its own divider, for a line the caller lays out. */
  readonly footer?: ReactNode;
  /** Called as the menu opens and closes. */
  readonly onOpenChange?: (open: boolean) => void;
}

const mark = (item: MenuItem): ReactNode => {
  if (item.tone === 'create') {
    return <Icon name="plus" size={13} className="text-ok" />;
  }
  return item.checked === true ? <Icon name="check" size={13} className="text-acc" /> : null;
};

const rowColumns = (plain: boolean, filled: boolean): string => {
  if (filled) {
    return 'grid-cols-1';
  }
  return plain ? 'grid-cols-[1fr_auto]' : 'grid-cols-[16px_1fr_auto]';
};

const firstItem = (root: HTMLElement | null): HTMLElement | null =>
  root?.querySelector<HTMLElement>('[role="menuitem"]') ?? null;

const Separator = (): ReactElement => <div role="separator" className="-mx-1 my-1 h-px bg-line" />;

/**
 * A list of actions or options that opens from a button (click, Enter or Space), with the cursor on
 * its first item. The arrow keys move between items and wrap. Tab and Escape close it and return
 * focus to the button, as choosing an item or clicking outside closes it. The button says it opens a menu and names the list it controls.
 */
export const Menu = ({
  trigger,
  items,
  hint,
  header,
  align = 'start',
  width = 'w-[380px]',
  plain = false,
  filled = false,
  footer,
  onOpenChange,
  ...rest
}: MenuProps): ReactElement => {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Tab') {
      // the surface sits in a portal at the end of the page, so the browser's own Tab would leave
      // the page altogether; closing hands focus back to the button, as Escape does
      event.preventDefault();
      setOpen(false);
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const here = document.activeElement as HTMLElement | null;
      const target = event.key === 'ArrowRight' ? '[data-menu-row-reach]' : '[role="menuitem"]';
      const goingToLink = event.key === 'ArrowRight';
      const onRow = here?.getAttribute('role') === 'menuitem';
      const onLink = here?.hasAttribute('data-menu-row-reach') === true;
      const sideways =
        (goingToLink && onRow) || (!goingToLink && onLink)
          ? here?.parentElement?.querySelector<HTMLElement>(target)
          : null;
      if (sideways !== null && sideways !== undefined) {
        event.preventDefault();
        sideways.focus();
      }
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    event.preventDefault();
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        '[role="menuitem"], [data-menu-reach], [role="radio"][aria-checked="true"]',
      ),
    ];
    const index = buttons.indexOf(document.activeElement as HTMLElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    buttons[(index + step + buttons.length) % buttons.length]?.focus();
  };
  return (
    <RadixPopover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange?.(next);
      }}
    >
      <RadixPopover.Trigger asChild aria-haspopup="menu" aria-controls={open ? menuId : undefined}>
        {trigger}
      </RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          role="none"
          align={align}
          sideOffset={4}
          onKeyDown={onKeyDown}
          onOpenAutoFocus={(event) => {
            // the items are out of the Tab order, so the popover's own pick would be the surface
            event.preventDefault();
            firstItem(event.currentTarget as HTMLElement | null)?.focus();
          }}
          collisionPadding={8}
          className={cx(
            menuSurface,
            'z-30 max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-32px)] overflow-auto',
            width,
          )}
        >
          {header === undefined ? null : (
            <>
              {header}
              <Separator />
            </>
          )}
          <div id={menuId} role="menu" aria-label={rest['aria-label']} className="grid">
            {items.map((item, index) => (
              <div
                key={index}
                role="none"
                className={item.reach === undefined ? 'contents' : 'relative'}
              >
                {item.separatorBefore === true ? <Separator /> : null}
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  aria-disabled={item.busy === true ? true : undefined}
                  onClick={() => {
                    if (item.busy === true) {
                      return;
                    }
                    if (item.keepOpen !== true) {
                      setOpen(false);
                      onOpenChange?.(false);
                    }
                    item.onSelect();
                  }}
                  className={cx(
                    menuRow,
                    rowColumns(plain, filled),
                    'hover:bg-hover focus:bg-hover focus:outline-none',
                    filled && 'focus:ring-2 focus:ring-acc focus:ring-inset',
                    item.tone === 'danger' && 'text-crit',
                  )}
                >
                  {plain || filled ? null : (
                    <span className="grid place-items-center">{mark(item)}</span>
                  )}
                  <span className={cx('min-w-0', item.checked === true && 'text-acc')}>
                    {item.label}
                  </span>
                  {filled ? null : <span className="text-small text-faint">{item.detail}</span>}
                </button>
                {item.reach}
              </div>
            ))}
            {footer === undefined ? null : (
              <div className="mt-1 -mr-1 -mb-1 -ml-1 border-t border-line text-small text-dim">
                {footer}
              </div>
            )}
            {hint === undefined ? null : (
              <div className="mt-1 border-t border-line px-2 pt-1.5 pb-1 text-meta text-faint">
                {hint}
              </div>
            )}
          </div>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};
