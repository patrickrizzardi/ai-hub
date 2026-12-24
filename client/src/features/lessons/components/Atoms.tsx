import type { CSSProperties, ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

export interface Look {
  readonly label: string;
  readonly colour: string;
  readonly dim?: boolean;
  readonly tail?: string;
  readonly pulse?: boolean;
}

/** A tinted chip with its dot, as the board draws a card's status. */
export const Pill = ({ look }: { readonly look: Look }): ReactElement => (
  <span
    style={{ '--c': look.colour } as CSSProperties}
    className={cx(
      'inline-flex flex-none items-center gap-[5px] rounded-chip py-1 pr-[7px] pl-1.5 text-micro leading-none font-medium whitespace-nowrap',
      look.dim === true
        ? 'bg-[color-mix(in_srgb,var(--c)_30%,transparent)] text-dim'
        : 'bg-[color-mix(in_srgb,var(--c)_13%,transparent)] text-(--c)',
    )}
  >
    <span
      aria-hidden="true"
      className={cx('size-1.5 rounded-round bg-(--c)', look.pulse === true && 'animate-pulse-dot')}
    />
    {look.label}
    {look.tail === undefined ? null : <span className="max-[720px]:hidden">{look.tail}</span>}
  </span>
);

const dayTimeWords = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

/** "4 Nov, 18:31". */
export const dayTime = (iso: string): string => dayTimeWords.format(new Date(iso));

/** The quieter line a part holds when it has nothing: "Nothing named." */
export const None = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <p className="m-0 text-ui leading-normal text-faint">{children}</p>
);
