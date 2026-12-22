import type { ReactElement } from 'react';

import type { IconName } from '@/components/ui/Icon';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { DriveKind, DriveStatus } from '../logic/proofModel';

const looks: Record<DriveStatus, { word: string; icon: IconName; tone: string }> = {
  finished: { word: 'Finished', icon: 'check', tone: 'bg-ok-soft text-ok ring-ok-edge' },
  abandoned: { word: 'Abandoned', icon: 'warn', tone: 'bg-warn-wash text-warn ring-warn-hair' },
  failed: { word: 'Failed', icon: 'crossCircle', tone: 'bg-crit-soft text-crit ring-crit-edge' },
  open: { word: 'Driving now', icon: 'clock', tone: 'bg-acc-soft text-acc ring-acc-edge' },
};

export const DriveStatusChip = ({ status }: { readonly status: DriveStatus }): ReactElement => {
  const look = looks[status];
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-chip px-[7px] py-[3px] text-small whitespace-nowrap ring-1 ring-inset',
        look.tone,
      )}
    >
      <Icon name={look.icon} size={12} />
      {look.word}
    </span>
  );
};

export const TagChip = ({ tag }: { readonly tag: string }): ReactElement => (
  <span className="rounded-chip bg-surface-2 px-1.5 py-[3px] font-mono text-small text-fg ring-1 ring-line ring-inset">
    {tag}
  </span>
);

const kindLooks: Record<DriveKind, { word: string; tone: string }> = {
  script: { word: 'Scripted', tone: 'bg-surface-2 text-fg ring-line' },
  manual: { word: 'Per-action, not counted', tone: 'bg-warn-wash text-warn ring-warn-hair' },
};

export const DriveKindChip = ({ kind }: { readonly kind: DriveKind }): ReactElement => {
  const look = kindLooks[kind];
  return (
    <span
      className={cx(
        'inline-flex items-center rounded-chip px-[7px] py-[3px] text-small whitespace-nowrap ring-1 ring-inset',
        look.tone,
      )}
    >
      {look.word}
    </span>
  );
};
