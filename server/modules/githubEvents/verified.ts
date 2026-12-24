const verifiedProjects = new Set<number>();

export const setWebhookVerified = (projectId: number, verified: boolean): void => {
  if (verified) verifiedProjects.add(projectId);
  else verifiedProjects.delete(projectId);
};

export const webhookVerified = (projectId: number): boolean => verifiedProjects.has(projectId);

export const backupInterval = (
  projectId: number,
  { verifiedMs, unverifiedMs }: { verifiedMs: number; unverifiedMs: number },
): number => (webhookVerified(projectId) ? verifiedMs : unverifiedMs);
