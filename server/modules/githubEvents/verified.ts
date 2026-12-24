const verifiedProjects = new Set<number>();

export const setWebhookVerified = (projectId: number, verified: boolean): void => {
  if (verified) verifiedProjects.add(projectId);
  else verifiedProjects.delete(projectId);
};

// True once the hub has read the project's hook back from GitHub as active and subscribed to every event it needs.
export const webhookVerified = (projectId: number): boolean => verifiedProjects.has(projectId);

export const backupInterval = (
  projectId: number,
  { verifiedMs, unverifiedMs }: { verifiedMs: number; unverifiedMs: number },
): number => (webhookVerified(projectId) ? verifiedMs : unverifiedMs);
