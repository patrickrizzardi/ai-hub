import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';
import { useCopy } from '@/lib/useCopy';

import type { ArtifactShare } from './api';
import { dayStamp, stubStamp } from './logic/expiry';

const COPIED_MS = 1200;

const copyWords = { idle: 'Copy link', copied: 'Copied', failed: 'Not copied' } as const;

const marksWords = { hidden: 'Hidden', read: 'Viewers see', write: 'Viewers add' } as const;

const expiresText = (expiresAt: Date | null, expired: boolean): string => {
  if (expiresAt === null) return 'Never';
  return expired ? `Expired ${dayStamp(expiresAt)}` : stubStamp(expiresAt);
};

const Stub = ({
  label,
  value,
  warn = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly warn?: boolean;
}): ReactElement => (
  <div>
    <div className="mb-[3px] text-micro text-dim">{label}</div>
    <div
      className={cx(
        'font-mono text-label leading-tight font-medium',
        warn ? 'text-warn' : 'text-fg',
      )}
    >
      {value}
    </div>
  </div>
);

export const SharePass = ({ share }: { readonly share: ArtifactShare }): ReactElement => {
  const { state, copy } = useCopy(share.url, COPIED_MS);
  const isPublic = share.access === 'public';
  const expired = share.status === 'expired';
  const expiresAt = share.expiresAt === null ? null : new Date(share.expiresAt);
  return (
    <div
      role="group"
      aria-label="Share link"
      className={cx(
        'relative flex flex-col rounded-control border',
        isPublic ? 'border-warn-hair bg-warn-wash' : 'border-line-strong bg-surface',
      )}
    >
      <div className="flex flex-col gap-2 p-3">
        <div className={cx('flex items-center gap-2 font-semibold', isPublic && 'text-warn')}>
          <Icon name={isPublic ? 'globe' : 'users'} size={14} />
          {isPublic
            ? 'Public link'
            : `Link for ${share.emails.length} ${share.emails.length === 1 ? 'person' : 'people'}`}
          {expired ? (
            <span className="rounded-chip bg-surface-3 px-1.5 py-[3px] text-micro font-medium text-prose">
              Expired
            </span>
          ) : null}
        </div>
        <div
          className={cx(
            'font-mono text-small leading-normal [overflow-wrap:anywhere]',
            expired ? 'text-dim line-through' : 'text-prose',
          )}
        >
          {share.url}
        </div>
        <div>
          <Button
            variant="secondary"
            size="sm"
            onClick={copy}
            aria-live="polite"
            className={cx(state === 'copied' && 'bg-ok-soft! text-ok! ring-ok-edge!')}
          >
            <Icon name={state === 'copied' ? 'check' : 'copy'} size={13} />
            {copyWords[state]}
          </Button>
          <span role="status" className="sr-only">
            {state === 'copied' ? 'Link copied' : ''}
          </span>
        </div>
      </div>
      <div
        aria-hidden="true"
        className="relative mx-2.5 h-0 border-t-2 border-dashed border-line-strong before:absolute before:-top-2 before:-left-[18px] before:size-3.5 before:rounded-round before:bg-rail before:content-[''] after:absolute after:-top-2 after:-right-[18px] after:size-3.5 after:rounded-round after:bg-rail after:content-['']"
      />
      <div className="grid grid-cols-4 gap-2 px-3 pt-2.5 pb-3 max-sm:grid-cols-2">
        <Stub
          label="Access"
          value={
            isPublic
              ? 'Anyone'
              : `${share.emails.length} ${share.emails.length === 1 ? 'email' : 'emails'}`
          }
          warn={isPublic}
        />
        <Stub
          label="Version"
          value={share.pinnedVersion === null ? 'Latest' : `v${share.pinnedVersion} pinned`}
        />
        <Stub label="Expires" value={expiresText(expiresAt, expired)} warn={expired} />
        <Stub label="Marks" value={marksWords[share.marks]} />
      </div>
    </div>
  );
};
