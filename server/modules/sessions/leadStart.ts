import type { LeadStart } from '../planning/wake';
import { sessionTitle, startHubSession } from './dispatch';
import { leadStartMessage } from './hubMessage';

// The session the hub starts for a lead whose confirmation card has no session of the lead's to
// wake (planning/wake.ts setLeadStarter): opened with a message naming the card.
export const startLeadSession = async (start: LeadStart): Promise<string> =>
  startHubSession({
    userId: start.userId,
    agentId: start.agentId,
    projectId: start.projectId,
    text: leadStartMessage({
      ...start.card,
      waitsOn: start.waitsOn,
      planSessionId: start.planSessionId,
    }),
    title: sessionTitle(`Confirm: ${start.card.title}`),
  });
