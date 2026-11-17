import { useState } from 'react';

import type { SshUntil } from '@shared/validation/SshAccess';

/** The owner's edit of a request's timer, kept apart from the request the server holds. */
export interface UntilDraft {
  /** The timer the owner set; undefined while they have not, so approving grants what was asked and sends no body. */
  readonly edited: SshUntil | undefined;
  readonly edit: (until: SshUntil) => void;
  readonly restore: () => void;
}

/**
 * A local draft of a request's timer (Frontend Server State SOP: a form edits its own draft, never
 * the fetched data). A refetch of the request leaves the draft alone; when the request's status
 * changes (a push of the decision) the draft is dropped, since the server's answer replaces it.
 * `status` is undefined until the request is read.
 */
export const useUntilDraft = (status: string | undefined): UntilDraft => {
  const [draft, setDraft] = useState<SshUntil | null>(null);
  const [seenStatus, setSeenStatus] = useState(status);
  if (seenStatus !== status) {
    setSeenStatus(status);
    setDraft(null);
  }
  return { edited: draft ?? undefined, edit: setDraft, restore: () => setDraft(null) };
};
