export interface DefaultBranchRefresh {
  projectId: number;
  userId: number;
}

type RefreshListener = (refresh: DefaultBranchRefresh) => void;

const listeners = new Set<RefreshListener>();

export const onDefaultBranchRefreshed = (listener: RefreshListener): void => {
  listeners.add(listener);
};

export const defaultBranchRefreshed = (refresh: DefaultBranchRefresh): void => {
  for (const listener of listeners) {
    try {
      listener(refresh);
    } catch (error) {
      console.error(
        `A listener of project ${refresh.projectId}'s default branch refresh failed`,
        error,
      );
    }
  }
};
