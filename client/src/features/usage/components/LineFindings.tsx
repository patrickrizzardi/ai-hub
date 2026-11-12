import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

/**
 * What a verifier reported in a round, one finding to a line under the agent that reported it. It
 * is plain text in the page: a keyboard, a screen reader and a touch all reach it, which a tooltip
 * on a status chip does not give them.
 */
export const LineFindings = ({
  name,
  findings,
  className,
}: {
  /** The agent that reported them, for the list's name. */
  readonly name: string;
  readonly findings: ReadonlyArray<string>;
  readonly className?: string;
}): ReactElement | null =>
  findings.length === 0 ? null : (
    <ul
      aria-label={`Findings of ${name}`}
      className={cx('m-0 grid list-none gap-1 p-0 text-label leading-[1.45] text-dim', className)}
    >
      {findings.map((finding) => (
        <li key={finding}>{finding}</li>
      ))}
    </ul>
  );
