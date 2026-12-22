import type { ReactElement } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { useAgents, useProjects } from '../library/api/queries';
import { useSessionsByIds } from '../sessions/api/boundedReads';
import { ProofBody } from './components/ProofBody';
import { NoSuchAddress, ProofLoadFailed, ProofLoading } from './components/ProofStates';
import { usePrProof } from './usePrProof';

const positive = (text: string | undefined): number | null => {
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
};

interface PrProofProps {
  readonly projectId: number;
  readonly prNumber: number;
}

const PrProof = ({ projectId, prNumber }: PrProofProps): ReactElement => {
  const [search] = useSearchParams();
  const projects = useProjects();
  const agents = useAgents();
  const project = projects.data?.find((row) => row.id === projectId);
  const projectName = project?.name ?? null;
  const proof = usePrProof(projectId, prNumber, search.get('head'));
  const sessions = useSessionsByIds(
    (proof.shown?.view.drives ?? []).flatMap((entry) =>
      entry.drive.sessionId === null ? [] : [entry.drive.sessionId],
    ),
  );

  if (proof.shown === null) {
    return proof.failure === null ? (
      <ProofLoading projectId={projectId} projectName={projectName} prNumber={prNumber} />
    ) : (
      <ProofLoadFailed
        projectId={projectId}
        projectName={projectName}
        prNumber={prNumber}
        failure={proof.failure}
        onRetry={proof.retry}
      />
    );
  }

  const agentNameOf = (sessionId: string | null): string | null => {
    const session = sessions.data?.find((row) => row.id === sessionId);
    return session === undefined
      ? null
      : (agents.data?.find((agent) => agent.id === session.agentId)?.name ?? null);
  };

  return (
    <ProofBody
      view={proof.shown.view}
      choice={proof.shown.choice}
      projectName={projectName}
      githubUrl={project?.githubUrl ?? null}
      merge={project?.gitApprovals.merge ?? null}
      agentNameOf={agentNameOf}
    />
  );
};

export const PrProofPage = (): ReactElement => {
  const params = useParams();
  const projectId = positive(params['projectId']);
  const prNumber = positive(params['number']);
  return projectId === null || prNumber === null ? (
    <NoSuchAddress />
  ) : (
    <PrProof projectId={projectId} prNumber={prNumber} />
  );
};
