import type { ReactElement } from 'react';

import { useNow } from '@/lib/clock';

import { GrantSwap } from '../../hostAccess/components/GrantSwap';
import type { AccessRequest } from '../../hostAccess/logic/accessRequest';
import { accessSwap, approveEffect } from '../../hostAccess/logic/accessRequest';
import { Section } from './DetailParts';

/**
 * The body of an SSH access request in the Inbox (4c), under the agent's reason: the grant swap
 * from what the agent holds now to what approving makes, and a line saying what approving does,
 * that it can be revoked on the agent's Tools tab and that the request never expires. A decided
 * request has no "now" to compare with, so only the decision block says what became of it.
 */
export const AccessRequestBody = ({
  detail,
}: {
  readonly detail: AccessRequest;
}): ReactElement | null => {
  const now = useNow();
  const { proposed, current } = detail;
  if (detail.status !== 'pending' || current === null) {
    return null;
  }
  const swap = accessSwap(current, proposed.until, now);
  return (
    <Section title="Access" label="Access">
      <GrantSwap swap={swap} until={proposed.until} now={now} />
      <p className="m-0 text-label leading-normal text-dim">
        {approveEffect(swap, proposed.until, proposed.level)} You can revoke it any time on{' '}
        {proposed.agentName}’s Tools tab. {proposed.agentName} did not wait for this: it carries on
        without the access. The request waits here until you decide; it never expires.
      </p>
    </Section>
  );
};
