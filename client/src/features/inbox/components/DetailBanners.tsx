import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement } from 'react';

import { Banner } from '@/components/ui/Banner';

import { appliedMessage, authorNames, cardMode, staleMessage } from '../logic/present';

/** What the owner just did to the request open on screen, confirmed above its body. */
export type Fresh = 'applied' | 'sent' | 'dismissed' | 'returned' | null;

/**
 * What the screen says after a decision: an approval that answers with the card still pending was
 * sent back to its authors (the server's clash), and a rejection of a card nobody can redo was a
 * dismissal.
 */
export const freshAfter = (
  how: 'approve' | 'reject',
  decided: LibraryChangeDetail,
  dismissing: boolean,
): Fresh => {
  if (how === 'approve') {
    return decided.status === 'pending' ? 'returned' : 'applied';
  }
  return dismissing ? 'dismissed' : 'sent';
};

/** The confirmation of the owner's last decision, above the request's body. */
const Confirmation = ({
  detail,
  fresh,
}: {
  readonly detail: LibraryChangeDetail;
  readonly fresh: Fresh;
}): ReactElement | null => {
  const who = authorNames(detail);
  if (fresh === 'applied') {
    return (
      <Banner tone="ok">
        <b>Applied.</b> {appliedMessage(detail)}
      </Banner>
    );
  }
  if (fresh === 'sent') {
    return (
      <Banner tone="neutral">
        <b>Rejection sent.</b> {who}{' '}
        {detail.decisionNote === null
          ? 'can propose again.'
          : 'reads your note and can propose again.'}
      </Banner>
    );
  }
  if (fresh === 'dismissed') {
    return (
      <Banner tone="neutral">
        <b>Dismissed.</b> Nothing was applied.
      </Banner>
    );
  }
  if (fresh === 'returned') {
    return (
      <Banner tone="neutral">
        <b>Sent back to {who}.</b> The item changed under it, so nothing was applied.
      </Banner>
    );
  }
  return null;
};

/** Why a waiting request is held back, or what approving it will do first. */
const Held = ({ detail }: { readonly detail: LibraryChangeDetail }): ReactElement | null => {
  const mode = cardMode(detail);
  if (detail.clash !== null) {
    return (
      <Banner tone="warn" role="note">
        <b>
          {mode === 'updating'
            ? `Being updated by ${detail.clash.beingUpdatedBy.join(', ')}.`
            : 'Nobody can update this request.'}
        </b>{' '}
        {detail.clash.text}
        {mode === 'updating' ? ' It comes back to you ready to approve.' : ' Dismiss it.'}
      </Banner>
    );
  }
  if (detail.stale) {
    const stale = staleMessage(detail);
    return (
      <Banner tone="warn" role="note">
        <b>{stale.lead}</b> {stale.rest}
      </Banner>
    );
  }
  if (detail.blocker !== null) {
    return (
      <Banner tone="neutral" role="note">
        <b>Approving sends this back to {authorNames(detail)} to update first.</b> {detail.blocker}
      </Banner>
    );
  }
  return null;
};

/** Everything that stands above a request's body: the last decision's confirmation, a refusal, and what holds it back. */
export const DetailBanners = ({
  detail,
  fresh,
  problem,
}: {
  readonly detail: LibraryChangeDetail;
  readonly fresh: Fresh;
  readonly problem: string | null;
}): ReactElement => (
  <>
    <Confirmation detail={detail} fresh={fresh} />
    {problem === null ? null : (
      <Banner tone="warn" role="alert">
        {problem}
      </Banner>
    )}
    {detail.status === 'pending' ? <Held detail={detail} /> : null}
    {detail.status === 'pending' && detail.applyError !== null ? (
      <Banner tone="warn" role="note">
        <b>The last approval could not be applied.</b> {detail.applyError}
      </Banner>
    ) : null}
  </>
);
