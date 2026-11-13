import type { ReactElement } from 'react';
import { Outlet } from 'react-router';

import { useAccountMenu } from '../features/auth/useAccountMenu';
import { usePendingCount } from '../features/inbox/api/queries';
import { useInboxSocket } from '../features/inbox/api/useInboxSocket';
import { useApprovedLessonCount } from '../features/lessons/api/queries';
import { useSecretsSocket } from '../features/secrets/api/useSecretsSocket';
import { useServicesSocket } from '../features/services/api/useServicesSocket';
import { useHostAccessSocket } from '../features/hostAccess/api/useHostAccessSocket';
import { useToolchainsSocket } from '../features/toolchains/api/useToolchainsSocket';
import { PlanMeters, usePlanLimitsSocket } from './planLimits';
import { TopBar } from './TopBar';

/**
 * The frame every page sits in, for a signed-in user only (features/auth/AuthGate.tsx): the top bar, with the plan meters, the Inbox's count of what waits
 * and the Lessons count of approved lessons, over one work area. It holds the sockets that keep those live, and the ones that keep the
 * secrets and accounts, the services and the toolchains live on every page that shows them. The 1px gap between
 * them is the hairline; the page behind shows through it. `@container` lets the bar tighten as the window
 * narrows (meter detail lines go first, then nav icons).
 */
export const AppShell = (): ReactElement => {
  usePlanLimitsSocket();
  useInboxSocket();
  useSecretsSocket();
  useServicesSocket();
  useToolchainsSocket();
  useHostAccessSocket();
  const account = useAccountMenu();
  const waiting = usePendingCount();
  // the approved lessons: an agent's lead approved them and the owner makes the change
  const lessons = useApprovedLessonCount();
  return (
    <div className="@container grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[52px_minmax(0,1fr)] gap-px bg-line-solid">
      <TopBar
        meters={<PlanMeters />}
        counts={{ '/inbox': waiting, '/lessons': lessons }}
        account={account}
      />
      <main className="min-h-0 overflow-auto bg-region">
        <Outlet />
      </main>
    </div>
  );
};
