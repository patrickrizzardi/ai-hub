import type { ReactElement } from 'react';
import { Outlet } from 'react-router';

import { usePendingCount } from '../features/inbox/api/queries';
import { useInboxSocket } from '../features/inbox/api/useInboxSocket';
import { useSecretsSocket } from '../features/secrets/api/useSecretsSocket';
import { useServicesSocket } from '../features/services/api/useServicesSocket';
import { PlanMeters, usePlanLimitsSocket } from './planLimits';
import { TopBar } from './TopBar';

/**
 * The frame every page sits in: the top bar, with the plan meters and the Inbox's count of what
 * waits, over one work area. It holds the sockets that keep those live, and the ones that keep the
 * secrets and accounts, and the services, live on every page that shows them. The 1px gap between
 * them is the hairline; the page behind shows through it. `@container` lets the bar tighten as the window
 * narrows (meter detail lines go first, then nav icons).
 */
export const AppShell = (): ReactElement => {
  usePlanLimitsSocket();
  useInboxSocket();
  useSecretsSocket();
  useServicesSocket();
  const waiting = usePendingCount();
  return (
    <div className="@container grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[52px_minmax(0,1fr)] gap-px bg-line-solid">
      <TopBar meters={<PlanMeters />} counts={{ '/inbox': waiting }} />
      <main className="min-h-0 overflow-auto bg-region">
        <Outlet />
      </main>
    </div>
  );
};
