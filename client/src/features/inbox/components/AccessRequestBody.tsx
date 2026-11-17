import type { ReactElement } from 'react';

import { useNow } from '@/lib/clock';

import { GrantSwap } from '../../hostAccess/components/GrantSwap';
import type { AccessRequest } from '../../hostAccess/logic/accessRequest';
import { accessSwap, approveEffect } from '../../hostAccess/logic/accessRequest';
import { Section } from './DetailParts';
import type { UntilDraft } from '../../hostAccess/components/useUntilDraft';

/**
 * The body of an SSH access request in the Inbox (4c), under the agent's reason: the grant swap
 * from what the agent holds now to what approving makes, and a line saying what approving does,
 * that it can be revoked on the agent's Tools tab and that the request never expires. A decided
 * request has no "now" to compare with, so only the decision block says what became of it.
 */
export const AccessRequestBody = ({
  detail,
  draft,
}: {
  readonly detail: AccessRequest;
  /** The owner's edit of the timer, kept by the detail that approves it. */
  readonly draft: UntilDraft;
}): ReactElement | null => {
  const now = useNow();
  const { proposed, current } = detail;
  if (detail.status !== 'pending' || current === null) {
    return null;
  }
  const until = draft.edited ?? proposed.until;
  const swap = accessSwap(current, until, now);
  return (
    <Section title="Access" label="Access">
      <GrantSwap
        swap={swap}
        until={until}
        now={now}
        edit={{
          edited: draft.edited !== undefined,
          onEdit: draft.edit,
          onRestore: draft.restore,
        }}
      />
      <p className="m-0 text-label leading-normal text-dim">
        {approveEffect(swap, until, proposed.level)} You can revoke it any time on{' '}
        {proposed.agentName}’s Tools tab. {proposed.agentName} did not wait for this: it carries on
        without the access. The request waits here until you decide; it never expires.
      </p>
    </Section>
  );
};
