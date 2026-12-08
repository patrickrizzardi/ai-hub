import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';
import type { PresenceKind } from '@shared/validation/LiveWork';

/**
 * Who is in a file right now (ui-standards "Editor"): ✎ editing in green or ◎ reading in blue, the
 * glyph and the word as well as the colour, with how long ago in whole seconds.
 */
export const PresenceChip = ({
  kind,
  secondsAgo,
}: {
  readonly kind: PresenceKind;
  readonly secondsAgo: number;
}): ReactElement => (
  <span
    className={cx(
      'inline-flex flex-none items-center gap-1 rounded-chip border px-1.5 py-[3px] text-micro leading-none font-medium whitespace-nowrap',
      kind === 'editing'
        ? 'border-ok-edge bg-ok-soft text-ok'
        : 'border-read-edge bg-read-soft text-read',
    )}
  >
    <span aria-hidden="true">{kind === 'editing' ? '✎' : '◎'}</span>
    {kind === 'editing' ? 'editing' : 'reading'} · {secondsAgo}s
  </span>
);
