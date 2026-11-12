import type { ReactElement, ReactNode } from 'react';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';

import type { UsageTabId } from '../logic/tabs';
import { tabOf, usageTabs } from '../logic/tabs';

/*
 * The page's tab strip and the panel under it (docs/mockups/usage.html, `tabStrip`): the eight
 * tabs in the mockup's order as an ARIA tablist. Arrow keys, Home and End move the selection and
 * focus together (roving tabindex), and the panel is a `tabpanel` labelled by its tab; the panel is
 * a Tab stop (Radix's) and keeps the page's focus ring. On a phone the strip scrolls sideways inside
 * its own row.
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
    <TabsList aria-label="Usage views" className="gap-0.5 px-2.5 max-[700px]:px-1">
      {usageTabs.map((one) => (
        <TabsTrigger
          key={one.id}
          value={one.id}
          className="shrink-0 px-[11px] pt-[13px] pb-3 whitespace-nowrap max-[700px]:px-2.5 max-[700px]:pt-3.5 max-[700px]:pb-[13px]"
        >
          {one.label}
        </TabsTrigger>
      ))}
    </TabsList>
    {/* the panel fills the scrolling column, so its focus ring sits inside the edge or the column clips it */}
    <TabsContent value={tab} className="focus-visible:-outline-offset-2">
      {children}
    </TabsContent>
  </Tabs>
);
