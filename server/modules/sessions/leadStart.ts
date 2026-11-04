import type { LeadStart } from '../planning/wake';
import { sessionTitle, startHubSession } from './dispatch';
import { backbriefLeadStartMessage, leadStartMessage } from './hubMessage';

// The session the hub starts for a lead whose card waits on it with no session of the lead's to
// wake (planning/wake.ts setLeadStarter): opened with a message naming the card and what it waits
// on, a planning session's confirmation or a worker's backbrief.
export const startLeadSession = async (start: LeadStart): Promise<string> =>
  startHubSession({
    userId: start.userId,
    agentId: start.agentId,
    projectId: start.projectId,
    text:
      start.on.kind === 'plan'
        ? leadStartMessage({
            ...start.card,
            waitsOn: start.on.waitsOn,
            planSessionId: start.on.planSessionId,
          })
        : backbriefLeadStartMessage(start.card),
    title: sessionTitle(
      `${start.on.kind === 'plan' ? 'Confirm' : 'Backbrief'}: ${start.card.title}`,
    ),
  });
