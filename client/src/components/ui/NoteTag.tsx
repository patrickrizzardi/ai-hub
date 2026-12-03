import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Tooltip } from './Tooltip';

/**
 * A small note beside a row's name: `warn` is "excluded", `outline` is "also <role>" (faint, so
 * not for a note that carries a fact to act on: use `neutral`, as "also direct" does), `accent` a
 * staged change such as "+ 2 agents", `neutral` a plain label such as "CLI".
 */
export type NoteTone = 'warn' | 'outline' | 'accent' | 'neutral';

const tones: Record<NoteTone, string> = {
  warn: 'bg-warn-soft font-medium text-warn',
  outline: 'text-faint ring-1 ring-line-solid ring-inset',
  accent: 'bg-acc-soft font-medium text-acc',
  neutral: 'text-dim ring-1 ring-line-solid ring-inset',
};

/** Each of these notes could be read two ways, so each takes its meaning as a tooltip. */
export const NoteTag = ({
  tone,
  tip,
  children,
}: {
  readonly tone: NoteTone;
  readonly tip?: string;
  readonly children: ReactNode;
}): ReactElement => {
  const tag = (
    <span
      tabIndex={tip === undefined ? undefined : 0}
      className={cx(
        'inline-block flex-none rounded-chip px-1.5 py-[3px] text-micro leading-none whitespace-nowrap no-underline',
        tones[tone],
      )}
    >
      {children}
    </span>
  );
  return tip === undefined ? tag : <Tooltip content={tip}>{tag}</Tooltip>;
};
