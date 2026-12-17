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
  const backupBanner = useBackupBanner();
  const { data: pauseAll } = usePauseAll();
  const account = useAccountMenu();
  const waiting = usePendingCount();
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
