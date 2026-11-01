import type { ReactElement } from 'react';
import { Outlet } from 'react-router';

import { PlanMeters, usePlanLimitsSocket } from './planLimits';
import { TopBar } from './TopBar';

/**
 * The frame every page sits in: the top bar, with the plan meters, over one work area. The 1px gap between them is the
 * hairline; the page behind shows through it. `@container` lets the bar tighten as the window
 * narrows (meter detail lines go first, then nav icons).
 */
export const AppShell = (): ReactElement => {
  usePlanLimitsSocket();
  return (
    <div className="@container grid h-full grid-rows-[52px_minmax(0,1fr)] gap-px bg-line-solid">
      <TopBar meters={<PlanMeters />} />
      <main className="min-h-0 overflow-auto bg-region">
        <Outlet />
      </main>
    </div>
  );
};
