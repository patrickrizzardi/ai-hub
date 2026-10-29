import * as RadixTabs from '@radix-ui/react-tabs';
import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

export const Tabs = RadixTabs.Root;

export const TabsList = ({
  className,
  ...rest
}: ComponentProps<typeof RadixTabs.List>): ReactElement => (
  <RadixTabs.List
    className={cx(
      'flex flex-none [scrollbar-width:none] gap-1 overflow-x-auto border-b border-line px-3.5',
      className,
    )}
    {...rest}
  />
);

interface TabsTriggerProps extends ComponentProps<typeof RadixTabs.Trigger> {
  /** A number shown beside the label, such as how many changes are staged on this tab. */
  readonly count?: number;
  /** Colours the count cyan: the number is changes waiting to be saved, not a plain total. */
  readonly staged?: boolean;
}

/** The selected tab gets the raised fill and a 2px cyan bottom edge. */
export const TabsTrigger = ({
  count,
  staged = false,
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
          'rounded-chip px-1.5 py-0.5 font-mono text-micro leading-none font-medium',
          staged ? 'bg-acc-soft text-acc' : 'bg-surface-2 text-dim',
        )}
      >
        {count}
      </span>
    )}
  </RadixTabs.Trigger>
);

export const TabsContent = RadixTabs.Content;
