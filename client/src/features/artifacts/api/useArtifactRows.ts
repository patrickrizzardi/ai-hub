import { useArtifactNames } from '../components/Atoms';
import type { ListRow } from '../logic/list';
import type { ArtifactRow } from './types';

/** The list's rows: each artifact with its maker's and its project's name. Empty while `artifacts` is unread. */
export const useArtifactRows = (
  artifacts: ReadonlyArray<ArtifactRow> | undefined,
): Array<ListRow> => {
  const names = useArtifactNames();
  return (artifacts ?? []).map((artifact) => ({
    artifact,
    agent: names.agentName(artifact.createdByAgentId),
    project: names.projectName(artifact.projectId),
  }));
};
