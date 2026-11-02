import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import type { DiffLayout } from './DiffRows';

interface LineNoteProps {
  /** Whose note it is and who reads it, such as "You · note for executor". */
  readonly who: string;
  /** Which diff layout it sits in, which decides how far it is indented under the line it is on. */
  readonly layout: DiffLayout;
  /** The note. A `<code>` in it takes the cyan code colour. */
  readonly children: ReactNode;
}

/**
 * A note on one line of a diff: a raised box with a cyan left edge, set under the line
 * it is about. In the side by side layout it lines up with the new text; inline, with the text
 * column.
 */
export const LineNote = ({ who, layout, children }: LineNoteProps): ReactElement => (
  <div
    className={cx(
      'mt-1 mr-3.5 mb-1.5 rounded-control bg-surface-2 px-2.5 py-2 font-sans text-ui leading-normal whitespace-normal shadow-[inset_2px_0_0_var(--color-acc)] [&_code]:font-mono [&_code]:text-small [&_code]:text-acc-2',
      layout === 'side' ? 'ml-[calc(50%+22px)]' : 'ml-[98px]',
    )}
  >
    <span className="mb-1 block text-small leading-[1.2] font-medium text-dim">{who}</span>
    {children}
  </div>
);
