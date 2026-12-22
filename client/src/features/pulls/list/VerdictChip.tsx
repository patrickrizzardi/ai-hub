import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';
import type { PullVerdict } from '@shared/validation/PullList';

import type { MergeApproval } from '@shared/validation/Project';

import { verdictLookOf } from '../components/verdictLook';

const chipShape =
  '[grid-area:chip] inline-flex h-6 items-center gap-1.5 justify-self-start rounded-chip border px-2 text-small whitespace-nowrap @max-[560px]:justify-self-end';

export const VerdictChip = ({
  verdict,
  merge,
}: {
  readonly verdict: PullVerdict | null;
  readonly merge: MergeApproval | null;
}): ReactElement => {
  if (verdict === null) {
    return (
      <span className={cx(chipShape, 'border-line-strong bg-surface-2 font-medium text-dim')}>
        <Icon name="clock" size={13} />
        No verdict yet
      </span>
    );
  }
  const look = verdictLookOf(verdict.kind, merge);
  return (
    <span
      title={look.title ?? undefined}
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
