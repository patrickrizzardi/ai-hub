import type { ReactElement, ReactNode } from 'react';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';

import type { UsageTabId } from '../logic/tabs';
import { tabOf, usageTabs } from '../logic/tabs';

/*
 * The page's tab strip and the panel under it (docs/mockups/usage.html, `tabStrip`): the eight
 * tabs in the mockup's order as an ARIA tablist. Arrow keys, Home and End move the selection and
 * focus together (roving tabindex), and the panel is a `tabpanel` labelled by its tab. On a phone the
 * strip scrolls sideways inside its own row.
 */

export const UsageTabs = ({
  tab,
  onTabChange,
  children,
}: {
  readonly tab: UsageTabId;
  readonly onTabChange: (tab: UsageTabId) => void;
  /** The selected tab's content. */
  readonly children: ReactNode;
}): ReactElement => (
  <Tabs value={tab} onValueChange={(next) => onTabChange(tabOf(next))}>
    <TabsList aria-label="Usage views" className="gap-0.5 px-2.5">
      {usageTabs.map((one) => (
        <TabsTrigger
          key={one.id}
          value={one.id}
          className="shrink-0 px-[11px] pt-[13px] pb-3 whitespace-nowrap"
        >
          {one.label}
        </TabsTrigger>
      ))}
    </TabsList>
    <TabsContent value={tab} className="outline-none">
      {children}
    </TabsContent>
  </Tabs>
);
