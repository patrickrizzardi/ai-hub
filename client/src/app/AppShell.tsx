import type { ReactElement } from 'react';
import { Outlet } from 'react-router';

import { useAccountMenu } from '../features/auth/useAccountMenu';
import { usePendingCount } from '../features/inbox/api/queries';
import { useInboxSocket } from '../features/inbox/api/useInboxSocket';
import { useNeedsYouCount } from '../features/lessons/api/queries';
import { useSecretsSocket } from '../features/secrets/api/useSecretsSocket';
import { useServicesSocket } from '../features/services/api/useServicesSocket';
import { heldMessagesOf } from '../features/pauseAll/logic/pauseView';
import { PauseAllBar } from '../features/pauseAll/components/PauseAllBar';
import { usePauseAll, usePauseAllSocket } from '../features/pauseAll/api/pauseAll';
import { useHostAccessSocket } from '../features/hostAccess/api/useHostAccessSocket';
import { useBackupSocket } from '../features/backup/api/useBackupSocket';
import { BackupBanner } from '../features/backup/banner/BackupBanner';
import { useBackupBanner } from '../features/backup/banner/useBackupBanner';
import { useMcpServersSocket } from '../features/mcpServers/api/useMcpServersSocket';
import { usePullVerdictSocket } from '../features/pulls/api/usePullVerdictSocket';
import { useToolchainsSocket } from '../features/toolchains/api/useToolchainsSocket';
import { PlanMeters, usePlanLimitsSocket } from './planLimits';
import { TopBar } from './TopBar';

/**
 * The frame every page sits in, for a signed-in user only (features/auth/AuthGate.tsx): the top bar, with the plan meters, the Inbox's count of what waits
 * and the Lessons count of lessons that need you, over one work area. It holds the sockets that keep those live, and the ones that keep the
 * secrets and accounts, the services, the toolchains, the MCP servers and the backup's last run live on every page that shows them. The 1px gap between
 * them is the hairline; the hub admin's backup banner takes a row under the top bar while a run is going, or has ended or failed; the Pause all status bar runs along the bottom; the page behind shows through it. `@container` lets the bar tighten as the window
 * narrows (meter detail lines go first, then nav icons).
 */
export const AppShell = (): ReactElement => {
  usePlanLimitsSocket();
  useInboxSocket();
  useSecretsSocket();
  useServicesSocket();
  useToolchainsSocket();
  usePullVerdictSocket();
  useHostAccessSocket();
  useMcpServersSocket();
  usePauseAllSocket();
  useBackupSocket();
  // the hub admin's backup banner: a row between the top bar and the page while a run is going, or has just ended or failed
  const backupBanner = useBackupBanner();
  const { data: pauseAll } = usePauseAll();
  const account = useAccountMenu();
  const waiting = usePendingCount();
  // the lessons to decide, and the approved ones not yet sent to an agent
  const lessons = useNeedsYouCount();
  return (
    <div
      className={`@container grid h-full grid-cols-[minmax(0,1fr)] gap-px bg-line-solid ${
        backupBanner === null
          ? 'grid-rows-[52px_minmax(0,1fr)_auto]'
          : 'grid-rows-[52px_auto_minmax(0,1fr)_auto]'
      }`}
    >
      <TopBar
        meters={<PlanMeters />}
        counts={{ '/inbox': waiting, '/lessons': lessons }}
        held={{ '/sessions': heldMessagesOf(pauseAll) }}
        account={account}
      />
      {backupBanner === null ? null : <BackupBanner state={backupBanner} />}
      <main className="min-h-0 overflow-auto bg-region">
        <Outlet />
      </main>
      <PauseAllBar />
    </div>
  );
};
