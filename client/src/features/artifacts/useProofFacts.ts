import { useStoredDoorVerdicts } from '../pulls/api/queries';
import { useSessionsByIds } from '../sessions/api/boundedReads';
import type { ArtifactDetail } from './api/types';
import type { ArtifactNames } from './components/Atoms';
import type { ProofFacts } from './components/ViewerStage';
import { headStandingOf } from './logic/proofFrames';

/** Who recorded a proof and whether its PR head is still the newest the hub has computed a verdict for. */
export const useProofFacts = (artifact: ArtifactDetail, names: ArtifactNames): ProofFacts => {
  const { proof } = artifact;
  const proofSessionId = proof?.sessionId ?? null;
  const proofSessions = useSessionsByIds(proofSessionId === null ? [] : [proofSessionId]);
  const verdictsWanted = proof !== null && proof.prNumber !== null && artifact.projectId !== null;
  const storedVerdicts = useStoredDoorVerdicts(
    artifact.projectId ?? 0,
    proof?.prNumber ?? 0,
    verdictsWanted,
  );
  const proofSession = proofSessions.data?.find((session) => session.id === proofSessionId);
  const newestHeadSha = storedVerdicts.data?.[0]?.headSha ?? null;
  return {
    agentName: proofSession === undefined ? null : names.agentName(proofSession.agentId),
    standing: headStandingOf(proof?.prHeadSha ?? null, newestHeadSha),
    newestHeadSha,
  };
};
