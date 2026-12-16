import type { RunWatchDeps } from '../ciRunWatch';
import { sendHubMessage } from './dispatch';
import { liveEndStored } from './handedOff';
import { ciRunEndMessage } from './hubMessage';
import { runReportDeps } from './runWatchWiring';

export const runWatchDeps: RunWatchDeps = {
  ...runReportDeps,
  deliver: async (userId, sessionId, report) => {
    const liveSession = await liveEndStored(sessionId);
    await sendHubMessage(userId, liveSession, ciRunEndMessage(report), null);
  },
};
