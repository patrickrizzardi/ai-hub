import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { ArtifactShare } from './api';
import { usePublishShares } from './api';
import { whenOrNull } from './logic/linkState';
import { clockTime } from './logic/expiry';
import type { ShownMark } from './MarkNumbers';
import { MarkNumbers } from './MarkNumbers';
import { PublishNow } from './PublishNow';
import { useJustPublished } from './useJustPublished';
import { ShareNotice } from './ShareNotice';

interface OnTheLinkProps {
  readonly artifactId: string;
  readonly share: ArtifactShare;
  readonly latestVersion: number;
  readonly marks: ReadonlyArray<ShownMark>;
  readonly onShowMark: (frameId: string, markId: number) => void;
}

const Version = ({ children }: { readonly children: string }): ReactElement => (
  <b className="font-medium text-prose">{children}</b>
);

const Clock = ({ children }: { readonly children: string }): ReactElement => (
  <b className="font-mono font-medium text-prose">{children}</b>
);

const ChangeLines = ({
  missing,
  changed,
  marks,
  onShowMark,
}: {
  readonly missing: ReadonlyArray<number>;
  readonly changed: ReadonlyArray<number>;
  readonly marks: OnTheLinkProps['marks'];
  readonly onShowMark: OnTheLinkProps['onShowMark'];
}): ReactElement => (
  <>
    {missing.length > 0 ? (
      <>
        <br />
        <span className="text-prose">
          {missing.length} of your marks {missing.length === 1 ? 'is' : 'are'} not on it yet:{' '}
        </span>
        <MarkNumbers numbers={missing} marks={marks} onShowMark={onShowMark} />
      </>
    ) : null}
    {changed.length > 0 ? (
      <>
        <br />
        <span className="text-prose">
          {changed.length} of your marks {changed.length === 1 ? 'was' : 'were'} edited or deleted
          since it was published:{' '}
        </span>
        <MarkNumbers numbers={changed} marks={marks} onShowMark={onShowMark} />
      </>
    ) : null}
  </>
);

const Lines = ({
  share,
  latestVersion,
  marks,
  onShowMark,
}: Omit<OnTheLinkProps, 'artifactId'>): ReactElement => {
  const now = new Date();
  const { link } = share;
  const shown = share.publishedVersion ?? latestVersion;
  const publishedAt = whenOrNull(link?.publishedAt, now);
  const marksUpTo = whenOrNull(link?.marksUpTo, now);
  const pinned = share.pinnedVersion !== null;
  const missing = link?.missingMarks ?? [];
  const changed = link?.changedMarks ?? [];
  const published = publishedAt === null ? null : <> · published {publishedAt}</>;
  if (share.marks === 'hidden') {
    return (
      <>
        Shows <Version>{`v${shown}`}</Version>
        {published}. Marks are hidden on this link, so new marks don’t change it.
      </>
    );
  }
  if (link?.predatesMarks === true) {
    return (
      <>
        Shows <Version>{`v${shown}`}</Version>. This link was made before marks existed: viewers
        can’t see or add marks until you publish it once.
      </>
    );
  }
  const head = pinned ? (
    <>
      Pinned to <Version>{`v${shown}`}</Version>
      {shown === latestVersion ? (
        ''
      ) : (
        <>
          ; the latest is <Version>{`v${latestVersion}`}</Version>
        </>
      )}
      .{' '}
      {marksUpTo === null ? null : (
        <>
          Your marks on v{shown} up to <Clock>{marksUpTo}</Clock> are on it.
        </>
      )}
    </>
  ) : (
    <>
      Shows <Version>{`v${shown}`}</Version>
      {marksUpTo === null ? null : (
        <>
          {' '}
          with your marks up to <Clock>{marksUpTo}</Clock>
        </>
      )}
      {published}.
    </>
  );
  return (
    <>
      {head}
      <ChangeLines missing={missing} changed={changed} marks={marks} onShowMark={onShowMark} />
      {pinned ? (
        <>
          <br />
          <span className="text-prose">
            Publish adds your newer marks on v{shown}. To show v{latestVersion}, set Version shown
            to “Always the latest”.
          </span>
        </>
      ) : null}
    </>
  );
};

export const OnTheLink = ({
  artifactId,
  share,
  latestVersion,
  marks,
  onShowMark,
}: OnTheLinkProps): ReactElement => {
  const publish = usePublishShares(artifactId);
  const { publishedAt, markPublished } = useJustPublished();
  const failed = share.lastPublishError !== null;
  const matches =
    share.marks !== 'hidden' &&
    !failed &&
    share.link !== null &&
    !share.link.predatesMarks &&
    share.link.missingMarks.length === 0 &&
    share.link.changedMarks.length === 0;
  return (
    <section aria-label="On the link" className="flex flex-col gap-2 pt-0.5">
      <h3 className="m-0 text-ui font-semibold">On the link</h3>
      <div className="text-label leading-normal text-dim">
        <Lines share={share} latestVersion={latestVersion} marks={marks} onShowMark={onShowMark} />
        {matches ? (
          <>
            <br />
            <span className="inline-flex items-center gap-1 text-ok">
              <Icon name="check" size={14} /> The link matches what you see.
            </span>
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-label">
        <PublishNow
          publishing={publish.isPending}
          onPublish={() =>
            publish.mutate([share.id], {
              onSuccess: ({ published }): void => {
                if (published.length > 0) markPublished();
              },
            })
          }
        />
        {publishedAt === null ? null : (
          <span role="status" className="inline-flex items-center gap-1 text-ok">
            <Icon name="check" size={14} /> Published {clockTime(publishedAt)}
          </span>
        )}
      </div>
      {failed ? (
        <ShareNotice
          tone="warn"
          role="alert"
          lead={`The link still shows v${share.publishedVersion ?? '?'}.`}
        >
          It could not be published: {share.lastPublishError}
        </ShareNotice>
      ) : null}
      {!failed && publish.data !== undefined && publish.data.failures.length > 0 ? (
        <ShareNotice tone="crit" role="alert" lead="Not published:">
          {publish.data.failures.join(' ')}
        </ShareNotice>
      ) : null}
    </section>
  );
};
