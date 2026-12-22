import type { ReactElement, ReactNode } from 'react';

import type { Step } from '@shared/validation/Walkthrough';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

const tagBase =
  'flex-none rounded-chip px-[5px] py-0.5 font-mono text-micro leading-[1.2] tracking-[0.06em] uppercase';

const tagLooks = {
  new: 'text-acc shadow-[inset_0_0_0_1px_var(--color-acc-edge)]',
  edited: 'bg-surface-3 text-fg shadow-[inset_0_0_0_1px_var(--color-line-strong)]',
  removed: 'text-dim shadow-[inset_0_0_0_1px_var(--color-line-strong)]',
  stuck: 'text-warn shadow-[inset_0_0_0_1px_var(--color-warn-edge)]',
} as const;

export const StepTag = ({
  tone,
  children,
}: {
  readonly tone: keyof typeof tagLooks;
  readonly children: ReactNode;
}): ReactElement => <span className={cx(tagBase, tagLooks[tone])}>{children}</span>;

export const StepNumber = ({
  children,
  tone = 'live',
}: {
  readonly children: ReactNode;
  readonly tone?: 'live' | 'stuck' | 'quiet' | 'plain';
}): ReactElement => (
  <span
    className={cx(
      'grid h-6 min-w-6 flex-none place-items-center rounded-chip border px-1 font-mono text-small',
      tone === 'live' && 'border-acc-edge text-acc',
      tone === 'stuck' && 'border-warn-edge text-warn',
      (tone === 'quiet' || tone === 'plain') && 'border-line-strong text-dim',
    )}
  >
    {children}
  </span>
);

export const outcomeMark = (step: Step): ReactElement => {
  if (step.state === 'removed') {
    return <Icon name="close" size={12} className="text-dim" />;
  }
  if (step.added !== null) {
    return <span className="inline-block size-2 rotate-45 rounded-[1px] bg-acc" />;
  }
  if (step.state === 'skipped') {
    return <span className="text-small text-dim">↷</span>;
  }
  return <Icon name="check" size={12} className="text-ok" />;
};
