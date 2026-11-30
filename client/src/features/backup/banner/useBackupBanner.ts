import { useState } from 'react';

import type { BackupStatus, BackupView } from '@shared/validation/Backup';

import { useBackup } from '../api/queries';
import { readDismissedFailure, writeDismissedFailure } from './dismissedFailure';

export type BannerFace = 'running' | 'finished' | 'failed';

export interface BackupBannerState {
  readonly face: BannerFace;
  readonly view: BackupView;
  /** When the client last received the view, in ms: a run that stops updating shows it. */
  readonly receivedAt: number;
  /** Hides this face for this run: a running banner only until the run ends, a failure for good. */
  readonly dismiss: () => void;
}

/** One run's identity: runs have no id of their own, and each starts at its own moment. */
export const runIdOf = (status: BackupStatus): string =>
  status.startedAt ?? status.finishedAt ?? 'unknown';

/**
 * What the hub-wide backup banner shows, or null for no row at all. Only the hub admin can read the
 * backup (anyone else gets 403, so no data and no banner). Running shows from the moment the run is
 * known until it ends. Finished shows only for a run this tab watched run, so a page opened
 * tomorrow does not announce yesterday's success. Failed shows for any failed last run, across
 * reloads, until its run is dismissed in this browser or the next run starts.
 */
export const useBackupBanner = (): BackupBannerState | null => {
  const backup = useBackup();
  const [watchedRun, setWatchedRun] = useState<string | null>(null);
  // the runs whose running or finished face was dismissed, as `face:run`; kept for this page only
  const [dismissedFaces, setDismissedFaces] = useState<ReadonlyArray<string>>([]);
  const [dismissedFailure, setDismissedFailure] = useState(readDismissedFailure);

  const view = backup.data;
  if (view === undefined) {
    return null;
  }
  const runId = runIdOf(view.status);
  // adjusting state while rendering, React's way to keep a value derived from what just arrived
  if (view.status.state === 'running' && watchedRun !== runId) {
    setWatchedRun(runId);
  }

  const dismissFace = (face: BannerFace): (() => void) => {
    return () => setDismissedFaces((faces) => [...faces, `${face}:${runId}`]);
  };
  const shown = (face: BannerFace): BackupBannerState | null =>
    dismissedFaces.includes(`${face}:${runId}`)
      ? null
      : { face, view, receivedAt: backup.dataUpdatedAt, dismiss: dismissFace(face) };

  switch (view.status.state) {
    case 'running':
      return shown('running');
    case 'succeeded':
      return watchedRun === runId ? shown('finished') : null;
    case 'failed':
      return dismissedFailure === runId
        ? null
        : {
            face: 'failed',
            view,
            receivedAt: backup.dataUpdatedAt,
            dismiss: () => {
              writeDismissedFailure(runId);
              setDismissedFailure(runId);
            },
          };
    case 'never':
      return null;
  }
};
