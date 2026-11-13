import * as RadixTabs from '@radix-ui/react-tabs';
import { useEffect, useRef } from 'react';
import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

export const Tabs = RadixTabs.Root;

/**
 * The row of tabs. Where it is too narrow for them it scrolls sideways, and it keeps the active tab
 * fully in view, a row's padding clear of the edge: on load, when another tab becomes active, when
 * a count beside it arrives and pushes it out, and when a tab changes width (a web font arriving
 * after the first scroll widens every label and pushes the active one past the edge).
 */
export const TabsList = ({
  className,
  ...rest
}: ComponentProps<typeof RadixTabs.List>): ReactElement => {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = list.current;
    if (row === null) {
      return undefined;
    }
    // Scrolls the row itself and nothing above it (scrollIntoView would also pull a page that has
    // been scrolled down back up to the strip), leaving the row's scroll padding clear of the edge.
    const showActive = (): void => {
      const tab = row.querySelector<HTMLElement>('[data-state="active"]');
      if (tab === null) {
        return;
      }
      const edge = Number.parseFloat(getComputedStyle(row).scrollPaddingLeft) || 0;
      const rowBox = row.getBoundingClientRect();
      const box = tab.getBoundingClientRect();
      if (box.right > rowBox.right - edge) {
        row.scrollLeft += box.right - (rowBox.right - edge);
      } else if (box.left < rowBox.left + edge) {
        row.scrollLeft -= rowBox.left + edge - box.left;
      }
    };
    const resize = new ResizeObserver(showActive);
    const watchTabs = (): void => {
      for (const tab of row.querySelectorAll('[role="tab"]')) {
        resize.observe(tab);
      }
    };
    watchTabs();
    showActive();
    const watch = new MutationObserver(() => {
      watchTabs();
      showActive();
    });
    watch.observe(row, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
    return (): void => {
      watch.disconnect();
      resize.disconnect();
    };
  }, []);
  return (
    <RadixTabs.List
      ref={list}
      className={cx(
        'flex flex-none scroll-px-3.5 [scrollbar-width:none] gap-1 overflow-x-auto border-b border-line px-3.5',
        className,
      )}
      {...rest}
    />
  );
};

interface TabsTriggerProps extends ComponentProps<typeof RadixTabs.Trigger> {
  /**
   * Shown beside the label: a number, such as how many changes are staged on this tab, or a short
   * phrase with its number, such as "1 expiring".
   */
  readonly count?: number | string;
  /** Colours the count cyan: the number is changes waiting to be saved, not a plain total. */
  readonly staged?: boolean;
  /** Colours the count amber: the number is something on the tab that needs you. */
  readonly warn?: boolean;
}

const countTone = (staged: boolean, warn: boolean): string => {
  if (warn) {
    return 'bg-warn-soft text-warn';
  }
  return staged ? 'bg-acc-soft text-acc' : 'bg-surface-2 text-dim';
};

/** The selected tab gets the raised fill and a 2px cyan bottom edge. */
export const TabsTrigger = ({
  count,
  staged = false,
  warn = false,
  className,
  children,
  ...rest
}: TabsTriggerProps): ReactElement => (
  <RadixTabs.Trigger
    className={cx(
      '-mb-px flex items-center gap-1.5 border-0 border-b-2 border-transparent bg-transparent px-3 py-2.5',
      'text-ui leading-none font-medium text-dim hover:bg-surface-2',
      'data-[state=active]:border-acc data-[state=active]:bg-hover data-[state=active]:text-fg',
      className,
    )}
    {...rest}
  >
    {children}
    {count === undefined ? null : (
      <span
        className={cx(
          'rounded-chip px-1.5 py-0.5 font-mono text-micro leading-none font-medium whitespace-nowrap',
          countTone(staged, warn),
        )}
      >
        {count}
      </span>
    )}
  </RadixTabs.Trigger>
);

export const TabsContent = RadixTabs.Content;
