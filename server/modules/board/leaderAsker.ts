export type LeaderAsker = (
  userId: number,
  sessionId: string,
  plan: { id: number; title: string },
  packWithQuestions: string,
) => Promise<void>;

let asker: LeaderAsker | null = null;

export const setLeaderAsker = (next: LeaderAsker): void => {
  asker = next;
};

export const askLeader: LeaderAsker = async (userId, sessionId, plan, packWithQuestions) => {
  if (asker === null) throw new Error('No leader asker is set: the app was built without one');
  await asker(userId, sessionId, plan, packWithQuestions);
};
