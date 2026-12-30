export interface CardReplacedNotice {
  replacedId: number;
  byId: number;
  sessions: Array<{ sessionId: string; kept: boolean }>;
}

export type CardReplacedListener = (userId: number, notice: CardReplacedNotice) => Promise<void>;

let listener: CardReplacedListener = async () => Promise.resolve();

export const setCardReplacedListener = (next: CardReplacedListener): void => {
  listener = next;
};

export const cardReplaced = async (userId: number, notice: CardReplacedNotice): Promise<void> => {
  try {
    await listener(userId, notice);
  } catch (error) {
    console.error(
      `Telling the authors of change ${notice.replacedId} it was replaced failed`,
      error,
    );
  }
};
