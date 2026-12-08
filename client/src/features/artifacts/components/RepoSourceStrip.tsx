import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';
import type { CopyState } from '@/lib/useCopy';
import { useCopy } from '@/lib/useCopy';

import type { RepoLink } from '../api/types';
import { repoRefWords, shortSha } from '../logic/proofFrames';

const COPIED_SHOWN_MS = 1600;

const Sha = ({ children }: { readonly children: string }): ReactElement => (
  <span className="rounded-chip bg-surface-2 px-1.5 py-0.5 font-mono text-small font-medium text-fg ring-1 ring-line ring-inset">
    {children}
  </span>
);

const copyLabels: Record<CopyState, string> = {
  idle: 'Copy the full SHA',
  copied: 'Copied the full SHA',
  failed: 'Not copied',
};

const CopyShaButton = ({ sha }: { readonly sha: string }): ReactElement => {
  const { state, copy } = useCopy(sha, COPIED_SHOWN_MS);
  const label = copyLabels[state];
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-live="polite"
      onClick={copy}
      className={cx(
        'inline-grid size-6 cursor-pointer place-items-center rounded-control border-0 bg-transparent hover:bg-hover hover:text-fg',
        state === 'failed' ? 'text-crit' : 'text-dim',
      )}
    >
      <Icon name={state === 'copied' ? 'check' : 'copy'} size={12} />
    </button>
  );
};

const StripNote = ({ repo, olderVersion }: RepoSourceStripProps): ReactElement | null => {
  if (repo.problem !== null) {
    return (
      <span className="ml-auto inline-flex items-center rounded-chip bg-warn-wash px-1.5 py-1 text-small leading-none text-warn ring-1 ring-warn-hair ring-inset">
        Not resolved
      </span>
    );
  }
  if (olderVersion === null) {
    return null;
  }
  return (
    <span className="ml-auto rounded-chip bg-surface-2 px-1.5 py-1 text-small leading-none whitespace-normal text-dim ring-1 ring-line ring-inset">
      Shows the file at {repoRefWords(repo.ref)} now, not as it was at v{olderVersion}
    </span>
  );
};

interface RepoSourceStripProps {
  readonly repo: RepoLink;
  /** The version in front, when it is older than the latest: the file shown is still today's. */
  readonly olderVersion: number | null;
}

export const RepoSourceStrip = ({ repo, olderVersion }: RepoSourceStripProps): ReactElement => {
  const problem = repo.problem !== null;
  return (
    <div
      aria-label="Repo link"
      className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line-solid bg-rail px-4 py-2 text-label text-dim max-sm:px-3"
    >
      <Icon name={problem ? 'warn' : 'repo'} size={14} className={problem ? 'text-warn' : ''} />
      <b className="font-semibold text-fg">{repo.projectName ?? 'Deleted project'}</b>
      <span className="font-mono text-fg">{repo.path}</span>
      <span aria-hidden="true" className="h-5 w-px bg-line-strong max-sm:hidden" />
      <span className="flex items-center gap-1.5">
        <Icon name="branch" size={13} />
        ref
        <Sha>{repoRefWords(repo.ref)}</Sha>
      </span>
      <span aria-hidden="true" className="h-5 w-px bg-line-strong max-sm:hidden" />
      <span className="flex items-center gap-1.5">
        <Icon name="commit" size={13} />
        commit
        {repo.sha === null ? (
          <span>none resolved</span>
        ) : (
          <>
            <Sha>{shortSha(repo.sha)}</Sha>
            <CopyShaButton sha={repo.sha} />
          </>
        )}
      </span>
      <StripNote repo={repo} olderVersion={olderVersion} />
    </div>
  );
};
