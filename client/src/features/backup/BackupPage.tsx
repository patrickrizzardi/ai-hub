import type { ReactElement } from 'react';

import { EmptyState } from '@/components/ui/EmptyState';
import { Spinner } from '@/components/ui/Spinner';

import { isNotAdmin, useBackup } from './api/queries';
import { BackupForm } from './components/BackupForm';
import { LastRun } from './components/LastRun';

/**
 * Settings › Backups: the daily database backup to the owner's S3 bucket, and its last run. Only the
 * hub admin may read it: any other caller gets a 403 from the hub, and then this page is the same
 * "Page not found" an unknown address shows, with nothing that says the feature exists. Read over
 * GET on load and kept live by the backup socket (the app shell's); a save swaps the hub's answer in.
 */
export const BackupPage = (): ReactElement => {
  const backup = useBackup();
  if (backup.isPending) {
    return (
      <div className="flex h-full">
        <Spinner className="m-auto" label="Loading" />
      </div>
    );
  }
  if (backup.isError) {
    return isNotAdmin(backup.error) ? (
      <EmptyState title="Page not found" description="Nothing lives at this address." />
    ) : (
      <EmptyState
        className="h-full"
        title="The backup settings could not be loaded"
        description={backup.error.message}
      />
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-[1000px] flex-col gap-4 px-4 pt-5 pb-10 sm:gap-5 sm:px-8 sm:pt-7 sm:pb-16">
      <header className="flex max-w-[620px] min-w-0 flex-col gap-1.5">
        <h1 className="m-0 text-title font-semibold">Backups</h1>
        <p className="m-0 text-ui leading-normal text-dim">
          A daily, encrypted copy of the hub’s database, sent to your own S3-compatible bucket
          (DigitalOcean Spaces or AWS). The two keys are sealed: once saved they can be replaced or
          cleared, never shown.
        </p>
        <p className="m-0 text-ui leading-normal text-dim">
          A restore after the hub’s database is lost can’t read this page, because these settings
          are stored in that database: the restore script then takes the bucket details, the two
          keys and SECRETS_ENCRYPTION_KEY from environment variables, so keep all of them outside
          the hub, such as in a password manager. While the hub is running,{' '}
          <code className="font-mono">--use-hub-settings</code> reads them from here instead. The
          steps are in docs/backup.md.
        </p>
        <p className="m-0 text-ui leading-normal text-dim">
          Backups only run when the hub’s APP_ENV is set to production.
        </p>
      </header>
      <LastRun status={backup.data.status} />
      <BackupForm view={backup.data} />
    </div>
  );
};
