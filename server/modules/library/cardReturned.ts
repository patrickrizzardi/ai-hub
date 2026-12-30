export type CardReturnedListener = (userId: number, changeId: number) => Promise<void>;

let listener: CardReturnedListener = async () => Promise.resolve();

export const setCardReturnedListener = (next: CardReturnedListener): void => {
  listener = next;
};

export const cardReturned = async (userId: number, changeId: number): Promise<void> => {
  try {
    await listener(userId, changeId);
  } catch (error) {
    console.error(`Sending change ${changeId} back to its authors failed`, error);
  }
};
