import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';

export const PageBar = ({
  projectId,
  projectName,
  children,
}: {
  readonly projectId: number | null;
  readonly projectName: string | null;
  readonly children?: ReactNode;
}): ReactElement => (
  <div className="flex min-h-14 flex-none flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line-solid bg-rail py-2 pr-5 pl-3 max-sm:pr-3">
    <Link
      to={projectId === null ? '/projects' : `/projects/${projectId}/git`}
      className="inline-flex items-center gap-1 rounded-control px-2 py-1.5 text-ui whitespace-nowrap text-dim no-underline hover:bg-surface-2 hover:text-fg max-sm:min-h-11"
    >
      <Icon name="left" size={14} />
      {projectName === null ? 'Projects' : `${projectName} · Git`}
    </Link>
    <span aria-hidden="true" className="h-5 w-px flex-none bg-line-strong max-sm:hidden" />
    {children}
  </div>
);

interface StateProps {
  readonly projectId: number;
  readonly projectName: string | null;
  readonly prNumber: number;
}

export const NoSuchAddress = (): ReactElement => (
  <div className="flex h-full min-h-0 flex-col bg-region">
    <PageBar projectId={null} projectName={null} />
    <EmptyState
      className="mx-auto max-w-[520px] py-16"
      icon={<Icon name="warn" size={28} />}
      title="This address names no pull request"
      description="A PR proof opens at /projects/<project id>/pulls/<PR number>."
    />
  </div>
);

export const ProofLoadFailed = ({
  projectId,
  projectName,
  prNumber,
  failure,
  onRetry,
}: StateProps & {
  readonly failure: { readonly status: number; readonly message: string };
  readonly onRetry: () => void;
}): ReactElement => (
  <div className="flex h-full min-h-0 flex-col bg-region">
    <PageBar projectId={projectId} projectName={projectName}>
      <h1 className="m-0 text-heading font-semibold">PR #{prNumber}</h1>
    </PageBar>
    <div
      role="alert"
      className="m-auto grid max-w-[420px] justify-items-center gap-2 px-6 py-16 text-center"
    >
      <span className="flex items-center gap-2 text-ui font-medium text-fg">
        <Icon name="crossCircle" size={15} className="text-crit" />
        The proof of PR #{prNumber} didn’t load
      </span>
      <span className="text-label leading-normal text-dim">
        The hub answered {failure.status}: {failure.message} No drive or recording is lost.
      </span>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        <Icon name="retry" size={13} />
        Try again
      </Button>
    </div>
  </div>
);

export const ProofLoading = ({ projectId, projectName, prNumber }: StateProps): ReactElement => (
  <div className="flex h-full min-h-0 flex-col bg-region">
    <PageBar projectId={projectId} projectName={projectName}>
      <h1 className="m-0 text-heading font-semibold">PR #{prNumber}</h1>
    </PageBar>
    <div aria-hidden="true" className="grid grid-cols-3 gap-3.5 p-5 max-sm:grid-cols-1">
      {[0, 1, 2].map((index) => (
        <div key={index} className="h-[70px] animate-pulse-dot rounded-control bg-surface" />
      ))}
    </div>
    <div role="status" className="flex items-center justify-center gap-2 py-10 text-ui text-dim">
      <Spinner size={13} label="Loading the proof" />
      Loading the proof of PR #{prNumber}…
    </div>
  </div>
);
