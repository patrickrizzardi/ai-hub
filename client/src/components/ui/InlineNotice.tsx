import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Tooltip } from './Tooltip';

export type NoticeTone = 'neutral' | 'warn' | 'info';

interface InlineNoticeProps {
  /** `neutral` is a faint hint, `warn` an amber heads-up, `info` a cyan note. */
  readonly tone?: NoticeTone;
  /** A note in its own well, such as "Each agent keeps its own definition". */
  readonly boxed?: boolean;
  /** Why the notice is there, on hover and focus. */
  readonly tip?: string;
  /** Buttons at the right, such as Cancel and Add. */
  readonly actions?: ReactNode;
  /** On a phone the actions take their own line under the text, each as wide as the line. */
  readonly actionsFullOnPhone?: boolean;
  readonly children: ReactNode;
}

const tones: Record<NoticeTone, string> = {
  neutral: 'text-faint',
  warn: 'text-warn',
  info: 'text-acc',
};

/**
 * A line of guidance inside a form or list: "Adding leadership would attach this to 3 more
 * agents", "Type to filter or create". Figures in it go in <b>.
 */
export const InlineNotice = ({
  tone = 'neutral',
  boxed = false,
  tip,
  actions,
  actionsFullOnPhone = false,
  children,
}: InlineNoticeProps): ReactElement => {
  const text = (
    <span tabIndex={tip === undefined ? undefined : 0} className="[&_b]:font-semibold">
      {children}
    </span>
  );
  return (
    <div
      role={tone === 'warn' ? 'status' : undefined}
      className={cx(
        'flex flex-wrap items-center gap-2.5',
        boxed
          ? 'rounded-control bg-bg px-3 py-2.5 text-ui leading-normal text-dim ring-1 ring-line ring-inset'
          : cx('text-small leading-normal', tones[tone]),
      )}
    >
      {tip === undefined ? text : <Tooltip content={tip}>{text}</Tooltip>}
      {actions === undefined ? null : (
        <span
          className={cx(
            'ml-auto flex gap-2',
            actionsFullOnPhone && 'max-sm:ml-0 max-sm:w-full max-sm:*:flex-1',
          )}
        >
          {actions}
        </span>
      )}
    </div>
  );
};
