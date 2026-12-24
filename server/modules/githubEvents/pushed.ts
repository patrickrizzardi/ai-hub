export interface RepositoryPush {
  userId: number;
  projectId: number;
}

type PushListener = (push: RepositoryPush) => void;

const listeners = new Set<PushListener>();

export const onRepositoryPushed = (listener: PushListener): void => {
  listeners.add(listener);
};

export const repositoryPushed = (push: RepositoryPush): void => {
  for (const listener of listeners) {
    try {
      listener(push);
    } catch (error) {
      console.error(`A listener of project ${push.projectId}'s push failed`, error);
    }
  }
};
