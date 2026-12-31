import { useState } from 'react';

import { useNow } from '@/lib/clock';
import { failureText } from '@/lib/failure';

import type { ArtifactShare } from './api';
import { useCreateShare, usePatchShare } from './api';
import type { ShareDraft, ShareIssue } from './logic/draft';
import { createBodyOf, draftIssues, isEmail, patchBodyOf, startDraft } from './logic/draft';

export interface ShareFormState {
  readonly now: number;
  readonly draft: ShareDraft;
  readonly issues: ReadonlyArray<ShareIssue>;
  readonly submitted: boolean;
  readonly issueOf: (field: ShareIssue['field']) => ShareIssue | undefined;
  readonly change: (next: Partial<ShareDraft>) => void;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly failure: string | null;
  readonly save: () => void;
  readonly discard: () => void;
}

export const useShareForm = (
  artifactId: string,
  latestVersion: number,
  share: ArtifactShare | null,
  onSaved: () => void,
): ShareFormState => {
  const now = useNow();
  const [edits, setEdits] = useState<Partial<ShareDraft> | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const create = useCreateShare(artifactId);
  const patch = usePatchShare(artifactId, share?.id ?? '');
  const mutation = share === null ? create : patch;

  const draft: ShareDraft = { ...startDraft(share, latestVersion), ...edits };
  const issues = draftIssues(draft, now);
  const keptBadEmails = draft.emails.some((email) => !isEmail(email));
  const shown = submitted
    ? issues
    : issues.filter((issue) => issue.field === 'emails' && keptBadEmails);
  const patchBody = share === null ? null : patchBodyOf(draft, share, now);

  const done = (): void => {
    setEdits(null);
    setSubmitted(false);
    onSaved();
  };
  const save = (): void => {
    if (mutation.isPending) return;
    setSubmitted(true);
    if (issues.length > 0) return;
    if (share === null) {
      create.mutate(createBodyOf(draft, now), { onSuccess: done });
    } else if (patchBody !== null) {
      patch.mutate(patchBody, { onSuccess: done });
    }
  };

  return {
    now,
    draft,
    issues,
    submitted,
    issueOf: (field) => shown.find((issue) => issue.field === field),
    change: (next) => {
      setEdits((held) => ({ ...held, ...next }));
      mutation.reset();
    },
    dirty: share === null ? edits !== null : patchBody !== null,
    saving: mutation.isPending,
    failure: failureText(mutation),
    save,
    discard: () => {
      setEdits(null);
      setSubmitted(false);
      mutation.reset();
    },
  };
};
