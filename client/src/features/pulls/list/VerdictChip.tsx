import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';
import type { PullVerdict } from '@shared/validation/PullList';

import { verdictLooks } from '../components/verdictLook';

const chipShape =
  '[grid-area:chip] inline-flex h-6 items-center gap-1.5 justify-self-start rounded-chip border px-2 text-small whitespace-nowrap @max-[560px]:justify-self-end';

export const VerdictChip = ({
  verdict,
}: {
  readonly verdict: PullVerdict | null;
}): ReactElement => {
  if (verdict === null) {
    return (
      <span className={cx(chipShape, 'border-line-strong bg-surface-2 font-medium text-dim')}>
        <Icon name="clock" size={13} />
        No verdict yet
      </span>
    );
  }
  const look = verdictLooks[verdict.kind];
  return (
    <span
      className={cx(
        chipShape,
        'font-semibold',
        look.text,
        verdict.onOlderHead ? 'border-line-strong bg-transparent' : look.box,
      )}
    >
      <Icon name={look.icon} size={13} />
      {look.word}
    </span>
  );
};
