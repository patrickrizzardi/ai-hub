import type { ReactElement } from 'react';
import { Link, Navigate, useParams } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';

import { useAllSessions } from '../sessions/api/queries';
import { ArtifactViewer } from './ArtifactViewer';
import { useArtifact, useArtifacts } from './api/queries';
import { useLibrarySocket } from '../library/api/useLibrarySocket';

const BackBar = ({ children }: { readonly children?: ReactElement }): ReactElement => (
  <div className="flex h-12 flex-none items-center gap-2.5 border-b border-line-solid bg-rail pr-3.5 pl-2.5">
    <Link
      to="/artifacts"
      className="inline-flex items-center gap-1 rounded-control px-2 py-1.5 text-ui text-dim no-underline hover:bg-surface-2 hover:text-fg"
    >
      <Icon name="left" size={14} />
      Artifacts
    </Link>
    {children}
  </div>
);

/** /artifacts/boards/:artifactId, the old board address: a migrated board kept its id as the artifact's. */
export const BoardLinkRedirect = (): ReactElement => {
  const { artifactId = '' } = useParams();
  return <Navigate to={`/artifacts/${artifactId}`} replace />;
};

/** /artifacts/:artifactId: loads the artifact, then opens its viewer. */
export const ArtifactViewerPage = (): ReactElement => {
  useLibrarySocket();
  const { artifactId = '' } = useParams();
  const artifact = useArtifact(artifactId);
  const known = useArtifacts().data?.find((row) => row.id === artifactId);
  // warms the session list the chat's picker reads, while the artifact itself loads
  useAllSessions();

  if (artifact.isPending) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-region">
        <BackBar>
          <span
            className="h-3 w-[220px] animate-pulse-dot rounded-chip bg-hover"
            aria-hidden="true"
          />
        </BackBar>
        <div className="flex min-h-0 flex-1">
          <div role="status" className="flex flex-1 items-start gap-2 p-5 text-ui text-dim">
            <Spinner size={13} label="Loading the artifact" />
            Loading {known === undefined ? 'the artifact' : `“${known.title}”`}…
          </div>
          <aside className="hidden w-[400px] flex-none border-l border-line-solid bg-rail lg:block">
            <div role="status" className="flex items-center gap-2 p-4 text-ui text-dim">
              <Spinner size={13} label="Loading the chat" />
              Loading the chat…
            </div>
          </aside>
        </div>
      </div>
    );
  }
  if (artifact.isError) {
    const missing = artifact.error.status === 404 || artifact.error.status === 400;
    return (
      <div className="flex h-full min-h-0 flex-col bg-region">
        <BackBar />
        <EmptyState
          className="mx-auto max-w-[520px] py-16"
          icon={<Icon name="warn" size={28} />}
          title={missing ? 'This artifact does not exist' : 'The artifact could not be loaded'}
          description={
            missing
              ? `No artifact has the id ${artifactId}. The link may be mistyped, or point to another hub.`
              : `${artifact.error.message} Nothing is lost: artifacts are kept in the hub’s database.`
          }
          action={
            missing ? (
              <Link to="/artifacts" className="inline-flex">
                <Button variant="secondary">
                  <Icon name="left" size={14} />
                  Back to Artifacts
                </Button>
              </Link>
            ) : (
              <Button onClick={() => void artifact.refetch()}>
                <Icon name="retry" size={14} />
                Try again
              </Button>
            )
          }
        />
      </div>
    );
  }
  return <ArtifactViewer key={artifact.data.id} artifact={artifact.data} />;
};
