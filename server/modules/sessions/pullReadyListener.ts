export type PullReadyListener = (userId: number, projectId: number, prNumber: number) => void;

let listener: PullReadyListener = () => undefined;

export const setPullReadyListener = (next: PullReadyListener): void => {
  listener = next;
};

export const pullMarkedReady = (userId: number, projectId: number, prNumber: number): void => {
  try {
    listener(userId, projectId, prNumber);
  } catch (error) {
    console.error(`Telling the hub that pull request ${prNumber} is ready failed`, error);
  }
};
