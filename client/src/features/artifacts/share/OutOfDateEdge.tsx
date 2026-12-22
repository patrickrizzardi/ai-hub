import type { ReactElement, ReactNode } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ArtifactShare } from './api';
import { usePublishShares } from './api';
import type { EdgeTone } from './logic/linkState';
import { edgeToneOf, leadShareOf, publishFailed, whenOrNull } from './logic/linkState';
import { clockTime } from './logic/expiry';
import type { ShownMark } from './MarkNumbers';
import { MarkNumbers } from './MarkNumbers';
import { PublishNow } from './PublishNow';
import { useJustPublished } from './useJustPublished';

const tones: Record<
  EdgeTone,
  { readonly edge: string; readonly tag: string; readonly word: string }
> = {
  acc: { edge: 'outline-acc', tag: 'ring-acc', word: 'text-acc' },
  warn: { edge: 'outline-warn', tag: 'ring-warn', word: 'text-warn' },
  crit: { edge: 'outline-crit', tag: 'ring-crit', word: 'text-crit' },
};

const tagIconOf = (failed: boolean, lead: ArtifactShare): 'close' | 'globe' | 'users' => {
  if (failed) return 'close';
  return lead.access === 'public' ? 'globe' : 'users';
};

const sentence = (text: string): string => (text.endsWith('.') ? text : `${text}.`);

const Reason = ({
  lead,
  marks,
  onShowMark,
  extra,
}: {
  readonly lead: ArtifactShare;
  readonly marks: ReadonlyArray<ShownMark>;
  readonly onShowMark: (frameId: string, markId: number) => void;
  readonly extra: string | null;
}): ReactElement => {
  const { link } = lead;
  if (extra !== null) return <span>Publish failed: {sentence(extra)}</span>;
  if (publishFailed(lead)) {
    const marksUpTo = whenOrNull(link?.marksUpTo, new Date());
    return (
      <span>
        Publish failed: {sentence(lead.lastPublishError ?? '')}
        {marksUpTo === null ? '' : ` The link still shows your marks up to ${marksUpTo}.`}
      </span>
    );
  }
  if (link?.predatesMarks === true) {
    return (
      <span>This link was made before marks. Publish once so viewers can see your marks.</span>
    );
  }
  const missing = link?.missingMarks ?? [];
  const changed = link?.changedMarks ?? [];
  return (
    <span>
      {missing.length > 0 ? (
        <>
          {missing.length} of your marks {missing.length === 1 ? 'isn’t' : 'aren’t'} on the link:{' '}
          <MarkNumbers numbers={missing} marks={marks} onShowMark={onShowMark} />
        </>
      ) : null}
      {missing.length > 0 && changed.length > 0 ? ' ' : null}
      {changed.length > 0 ? (
        <>
          {changed.length} of your marks {changed.length === 1 ? 'was' : 'were'} edited or deleted
          since the link was published:{' '}
          <MarkNumbers numbers={changed} marks={marks} onShowMark={onShowMark} />
        </>
      ) : null}
    </span>
  );
};

interface OutOfDateEdgeProps {
  readonly artifactId: string;
  readonly behind: ReadonlyArray<ArtifactShare>;
  readonly marks: ReadonlyArray<ShownMark>;
  readonly onShowMark: (frameId: string, markId: number) => void;
  readonly children: ReactNode;
}

export const OutOfDateEdge = ({
  artifactId,
  behind,
  marks,
  onShowMark,
  children,
}: OutOfDateEdgeProps): ReactElement => {
  const publish = usePublishShares(artifactId);
  const { publishedAt, markPublished } = useJustPublished();
  const lead = leadShareOf(behind);
  const tone = tones[edgeToneOf(behind)];
  const failure = publish.data?.failures[0] ?? null;
  const publishing = publish.isPending;
  let tag: ReactElement | null = null;
  if (lead !== null) {
    const failed = edgeToneOf(behind) === 'crit';
    tag = (
      <div
        role="status"
        className={cx(
          'relative z-[4] -mx-2.5 -mt-2.5 mb-2 flex min-h-9 w-fit max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-tl-control rounded-br-control bg-rail py-[5px] pr-2 pl-2.5 text-label leading-normal text-prose ring-1 ring-inset max-sm:w-auto max-sm:rounded-none',
          tone.tag,
        )}
      >
        <span
          className={cx(
            'inline-flex items-center gap-1.5 font-semibold whitespace-nowrap',
            tone.word,
          )}
        >
          <Icon name={tagIconOf(failed, lead)} size={14} />
          Not published{behind.length > 1 ? ` · ${behind.length} links` : ''}
        </span>
        <Reason lead={lead} marks={marks} onShowMark={onShowMark} extra={failed ? null : failure} />
        <PublishNow
          publishing={publishing}
          label={failed ? 'Try again' : 'Publish now'}
          onPublish={() =>
            publish.mutate(
              behind.map((share) => share.id),
              {
                onSuccess: ({ published }): void => {
                  if (published.length > 0) markPublished();
                },
              },
            )
          }
        />
      </div>
    );
  } else if (publishedAt !== null) {
    tag = (
      <div
        role="status"
        className="mb-2 flex items-start gap-2 rounded-control bg-ok-soft px-2.5 py-2 text-label leading-normal text-fg ring-1 ring-ok-edge ring-inset"
      >
        <Icon name="check" size={14} className="mt-0.5 flex-none text-ok" />
        <span>
          <b className="font-semibold text-ok">Published {clockTime(publishedAt)}.</b> The link
          matches what you see.
        </span>
      </div>
    );
  }
  const edged = lead !== null;
  return (
    <div
      className={cx(
        'flex min-h-0 flex-1 flex-col',
        edged && cx('rounded-control p-2.5 outline-2 -outline-offset-2 outline-dashed', tone.edge),
        !edged && publishedAt !== null && 'p-2.5',
      )}
    >
      {tag}
      {children}
    </div>
  );
};
