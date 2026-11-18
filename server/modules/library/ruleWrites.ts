import type { Transaction } from 'sequelize';

/*
 * Who is told after a project rule is written (rules.ts saveRule, updateRule, deleteRule): the rules
 * sync (rulesSync/trigger.ts), which sends the change to the project's repository in the
 * background. A registry rather than an import, so the library does not depend on git. The listener
 * runs once the write's transaction has committed, so a rollback tells no one, and a listener's
 * failure fails no write.
 */

type Listener = (userId: number, projectId: number) => void;

const listeners = new Set<Listener>();

export const onProjectRuleWrite = (listener: Listener): void => {
  listeners.add(listener);
};

// Tells the listeners of each project (a rule moved between projects names both) after the commit.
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
