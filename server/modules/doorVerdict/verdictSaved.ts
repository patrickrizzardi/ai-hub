export interface SavedVerdict {
  userId: number;
  projectId: number;
  prNumber: number;
}

type VerdictSavedListener = (saved: SavedVerdict) => Promise<void>;

let listener: VerdictSavedListener = async () => Promise.resolve();

export const setVerdictSavedListener = (next: VerdictSavedListener): void => {
  listener = next;
};

export const notifyVerdictSaved = async (saved: SavedVerdict): Promise<void> => {
  try {
    await listener(saved);
  } catch (error) {
    console.error(
      `Telling the pull request list that the verdict of #${saved.prNumber} of project ${saved.projectId} was saved failed`,
      error,
    );
  }
};
