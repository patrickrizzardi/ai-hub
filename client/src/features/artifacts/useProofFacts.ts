import { useStoredDoorVerdicts } from '../pulls/api/queries';
import { useAllSessions } from '../sessions/api/queries';
import type { ArtifactDetail } from './api/types';
import type { ArtifactNames } from './components/Atoms';
import type { ProofFacts } from './components/ViewerStage';
import { headStandingOf } from './logic/proofFrames';

/** Who recorded a proof and whether its PR head is still the newest the hub has computed a verdict for. */
export const useProofFacts = (artifact: ArtifactDetail, names: ArtifactNames): ProofFacts => {
  const { proof } = artifact;
  const allSessions = useAllSessions();
  const verdictsWanted = proof !== null && proof.prNumber !== null && artifact.projectId !== null;
  const storedVerdicts = useStoredDoorVerdicts(
    artifact.projectId ?? 0,
    proof?.prNumber ?? 0,
    verdictsWanted,
  );
  const proofSession = allSessions.data?.find((session) => session.id === proof?.sessionId);
  const newestHeadSha = storedVerdicts.data?.[0]?.headSha ?? null;
  return {
    agentName: proofSession === undefined ? null : names.agentName(proofSession.agentId),
    standing: headStandingOf(proof?.prHeadSha ?? null, newestHeadSha),
    newestHeadSha,
  };
};
