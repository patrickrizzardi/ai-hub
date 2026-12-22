import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { ArtifactShare } from './api';
import { dayStamp, longStamp } from './logic/expiry';

interface PublicBandProps {
  readonly share: ArtifactShare;
  readonly latestVersion: number;
  readonly onManage: () => void;
}

export const PublicBand = ({ share, latestVersion, onManage }: PublicBandProps): ReactElement => {
  const version =
    share.pinnedVersion === null ? `latest (v${latestVersion})` : `v${share.pinnedVersion}`;
  const adds = share.marks === 'write';
  const expiresAt = share.expiresAt === null ? null : new Date(share.expiresAt);
  return (
    <div
      role="status"
      className="flex min-h-9 flex-none flex-wrap items-center gap-2.5 border-b border-warn-hair bg-warn-wash px-3.5 py-1.5 text-label shadow-[inset_0_2px_0_var(--color-warn)] max-sm:min-h-11"
    >
      <Icon name="globe" size={14} className="flex-none text-warn" />
      <b className="font-semibold text-warn">Public</b>
      <span className="text-prose max-sm:hidden">
        Anyone with the link can open {version}
        {adds ? ' and add marks' : ''}, no sign-in ·{' '}
        {expiresAt === null ? 'never expires' : `expires ${longStamp(expiresAt)}`}
      </span>
      <span className="text-prose sm:hidden">
        Anyone with the link · {version}
        {adds ? ' · adds marks' : ''} ·{' '}
        {expiresAt === null ? 'no expiry' : `until ${dayStamp(expiresAt)}`}
      </span>
      <button
        type="button"
        onClick={onManage}
        className="ml-auto inline-flex cursor-pointer items-center border-0 bg-transparent text-fg underline decoration-warn-edge underline-offset-[3px] max-sm:min-h-8"
      >
        Manage
      </button>
    </div>
  );
};
