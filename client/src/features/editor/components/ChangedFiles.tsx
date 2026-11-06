import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';
import type { WorktreeChangedFile } from '@shared/validation/Worktree';

import { statusTone } from '../logic/worktrees';

const tones = {
  new: 'text-ok',
  gone: 'text-crit',
  conflict: 'text-warn',
  changed: 'text-vc-modified',
} as const;

/** The files a commit or a discard acts on: status letter, path, and lines added and removed. */
export const ChangedFiles = ({
  files,
}: {
  readonly files: ReadonlyArray<WorktreeChangedFile>;
}): ReactElement => (
  <div
    role="list"
    aria-label="Files changed"
    className="grid gap-px rounded-control bg-bg py-1 ring-1 ring-line ring-inset"
  >
    {files.map((file) => (
      <div
        key={file.path}
        role="listitem"
        className="flex min-w-0 items-baseline gap-2.5 px-3 py-[5px] font-mono text-label leading-[1.4]"
      >
        <span className={cx('flex-none', tones[statusTone(file.status)])}>{file.status}</span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{file.path}</span>
        {file.added === null ? null : (
          <span className="flex-none text-faint">
            <i className="text-ok not-italic">+{file.added}</i>
            {file.removed === null || file.removed === 0 ? null : (
              <span className="text-crit"> −{file.removed}</span>
            )}
          </span>
        )}
      </div>
    ))}
  </div>
);
