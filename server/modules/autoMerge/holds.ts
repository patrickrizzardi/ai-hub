export interface AutoMergeHold {
  headSha: string;
  reason: string;
  recordedAt: Date;
}

const holdsByProject = new Map<number, Map<number, AutoMergeHold>>();

export const replaceProjectHolds = (
  projectId: number,
  holds: ReadonlyMap<number, AutoMergeHold>,
): void => {
  if (holds.size === 0) holdsByProject.delete(projectId);
  else holdsByProject.set(projectId, new Map(holds));
};

export const holdOfPull = (
  projectId: number,
  pull: { number: number; headSha: string },
): AutoMergeHold | null => {
  const hold = holdsByProject.get(projectId)?.get(pull.number);
  return hold !== undefined && hold.headSha === pull.headSha ? hold : null;
};

export const setPullHold = (
  projectId: number,
  prNumber: number,
  hold: AutoMergeHold | null,
): void => {
  const holds = new Map(holdsByProject.get(projectId) ?? []);
  if (hold === null) holds.delete(prNumber);
  else holds.set(prNumber, hold);
  replaceProjectHolds(projectId, holds);
};
