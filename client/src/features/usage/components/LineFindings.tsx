import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

export const LineFindings = ({
  name,
  findings,
  className,
}: {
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
