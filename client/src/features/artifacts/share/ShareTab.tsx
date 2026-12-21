import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';

import type { ApiError } from '../../library/api/http';
import type { ArtifactShare } from './api';
import { currentShareOf, useRepublishShare } from './api';
import { clockTime, longStamp } from './logic/expiry';
import { RevokeDialog } from './RevokeDialog';
import { SharePass } from './SharePass';
import type { ShareArtifact } from './ShareForm';
import { ShareForm } from './ShareForm';
import { ShareNotice } from './ShareNotice';

interface ShareTabProps {
  readonly artifact: ShareArtifact;
  readonly shares: UseQueryResult<Array<ArtifactShare>, ApiError>;
}

const NotShared = (): ReactElement => (
  <div
    role="status"
    className="flex items-start gap-2.5 rounded-control bg-surface p-3 ring-1 ring-line-strong ring-inset"
  >
    <span className="grid gap-0.5">
      <b className="text-ui font-semibold">Not shared</b>
      <span className="text-small leading-normal text-dim">
        Only people signed in to this hub can see it.
      </span>
    </span>
  </div>
);

const Stale = ({
  artifactId,
  share,
}: {
  readonly artifactId: string;
  readonly share: ArtifactShare;
}): ReactElement | null => {
  const republish = useRepublishShare(artifactId, share.id);
  if (share.pinnedVersion !== null || share.lastPublishError === null) return null;
  return (
    <ShareNotice tone="warn" lead={`The link still shows v${share.publishedVersion ?? '?'}.`}>
      The newest version could not be published: {share.lastPublishError}{' '}
      <Button
        variant="secondary"
        size="sm"
        aria-disabled={republish.isPending}
        onClick={() => {
          if (!republish.isPending) republish.mutate();
        }}
        className="ml-1"
      >
        Publish again
      </Button>
      {republish.isError ? <span className="ml-2 text-crit">{republish.error.message}</span> : null}
    </ShareNotice>
  );
};

export const ShareTab = ({ artifact, shares }: ShareTabProps): ReactElement => {
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokedAt, setRevokedAt] = useState<Date | null>(null);
  const share = currentShareOf(shares.data);
  const scroller = useRef<HTMLDivElement>(null);
  const shareId = share?.id ?? null;
  useEffect(() => {
    if (scroller.current !== null) scroller.current.scrollTop = 0;
  }, [shareId, revokedAt]);

  if (shares.isPending) {
    return (
      <div className="grid min-h-[200px] flex-1 place-items-center text-ui text-prose">
        <span role="status" className="flex items-center gap-2">
          <Spinner size={13} label="Reading share settings…" />
          Reading share settings…
        </span>
      </div>
    );
  }
  if (shares.isError) {
    return (
      <div className="flex flex-col gap-3 p-3.5">
        <ShareNotice tone="crit" role="alert" lead="Share settings did not load:">
          {shares.error.message}
        </ShareNotice>
        <div>
          <Button variant="secondary" size="sm" onClick={() => void shares.refetch()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  const expired = share?.status === 'expired';
  return (
    <div
      ref={scroller}
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-3.5 max-sm:overflow-visible"
    >
      {share === null ? (
        <>
          <NotShared />
          {revokedAt === null ? null : (
            <ShareNotice tone="ok" lead="Link revoked.">
              It stopped working at {clockTime(revokedAt)}. A new link gets a new address.
            </ShareNotice>
          )}
        </>
      ) : (
        <>
          <SharePass share={share} />
          <Stale artifactId={artifact.id} share={share} />
        </>
      )}
      {expired && share.expiresAt !== null ? (
        <ShareNotice tone="warn" lead="This link has expired.">
          It stopped working on {longStamp(new Date(share.expiresAt))}. An expired link can’t be
          changed: revoke it, then share again for a new link.
        </ShareNotice>
      ) : (
        <ShareForm
          key={share?.id ?? 'new'}
          artifact={artifact}
          share={share}
          savedAt={savedAt}
          onSaved={() => {
            setSavedAt(new Date());
            setRevokedAt(null);
          }}
        />
      )}
      {share === null ? null : (
        <div className="flex flex-col gap-1 border-t border-line pt-3.5">
          <h3 className="m-0 text-ui font-semibold">Stop sharing</h3>
          <p className="m-0 mb-2.5 text-small leading-normal text-dim">
            Revoking kills this link for everyone at once. It can’t be turned back on.
          </p>
          <div>
            <Button variant="danger" size="sm" onClick={() => setRevoking(true)}>
              Revoke link…
            </Button>
          </div>
          <RevokeDialog
            artifactId={artifact.id}
            artifactTitle={artifact.title}
            share={share}
            open={revoking}
            onOpenChange={setRevoking}
            onRevoked={() => {
              setRevoking(false);
              setSavedAt(null);
              setRevokedAt(new Date());
            }}
          />
        </div>
      )}
    </div>
  );
};
