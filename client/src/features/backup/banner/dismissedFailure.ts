import { readStored, writeStored } from '@/lib/usePersistedChoice';

const storageKey = 'hub.backup.dismissedFailure';

/** The run whose failure this browser dismissed (see runIdOf); null when none, or storage is unreadable. */
export const readDismissedFailure = (): string | null =>
  readStored(storageKey, (stored) => stored, null);

/** Remembers the dismissed run in this browser; storage that refuses only means it is not kept past this page. */
export const writeDismissedFailure = (runId: string): void => {
  writeStored(storageKey, runId);
};
