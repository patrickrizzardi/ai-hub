import type { Transaction } from 'sequelize';

type Listener = (userId: number, projectId: number) => void;

const listeners = new Set<Listener>();

export const onProjectRuleWrite = (listener: Listener): void => {
  listeners.add(listener);
};

export const tellProjectRuleWrite = (
  transaction: Transaction,
  userId: number,
  projectIds: ReadonlyArray<number | null>,
): void => {
  const named = [...new Set(projectIds)].filter((id): id is number => id !== null);
  if (named.length === 0) return;
  transaction.afterCommit(() => {
    for (const projectId of named) {
      for (const listener of listeners) {
        try {
          listener(userId, projectId);
        } catch (error) {
          console.error(`A project rule listener failed for project ${projectId}`, error);
        }
      }
    }
  });
};
