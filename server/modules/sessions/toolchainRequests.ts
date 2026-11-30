import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { proposeChange } from '../library/changes';
import { requestRefusalText, requestStanding } from '../toolchains/toolchainRequestAvailability';
import { asToolError } from './hubLibraryWrite';
import { ownedSession } from './sessions';

/*
 * The toolchain_request tool's operation (the tool is claude/tools/toolchainRequest.ts; the request
 * is a library change of kind toolchain, toolchains/toolchainRequestSpec.ts, so the Inbox, its
 * approval, its rejection, the cap on an agent's waiting requests and a new request replacing the
 * agent's waiting one are library/changes.ts's own). Bound to the calling session: the project is
 * the session's own, read from its row on every call (so a change_project is followed), and nothing
 * about which project is the agent's to name. The request always waits in the owner's Inbox and the
 * call answers at once; the owner's decision reaches the agent as a hub message
 * (changeDecisions.ts toolchainDecisionMessage). Refused (HubToolError) for a session with no
 * project, for an agent the owner switched asking off for (toolchains/toolchainRequestAvailability.ts,
 * read again on every call), and for what the spec refuses: a toolchain or version that is not available (naming what
 * is), one the project has attached already, too many requests waiting.
 */

const submittedText = (changeId: number, name: string, replaced: Array<number>): string =>
  `Submitted as request ${changeId} (${name}) for the owner's decision: it waits in their Inbox until they decide or you replace it, and never expires. You do not wait for it: carry on with what you can do without the toolchain. The decision reaches you later as a message from the hub; if the owner approves, the toolchain is mounted when your next step starts, not in this one.${
    replaced.length === 0
      ? ''
      : ` It replaced your earlier request ${replaced.join(', ')}, which is no longer waiting.`
  }`;

export const toolchainRequestOps = (
  caller: HubCaller & { agentId: number },
): Pick<HubOps, 'toolchainRequest'> => {
  const { userId, sessionId, agentId } = caller;
  return {
    toolchainRequest: async ({ toolchain, version, reason }) => {
      const refusal = requestRefusalText(await requestStanding(userId, agentId));
      if (refusal !== null) {
        throw new HubToolError(`your request was refused, so nothing was asked: ${refusal}`);
      }
      const session = await ownedSession(userId, sessionId);
      if (session.noProject || session.projectId === null) {
        throw new HubToolError(
          'your request was refused, so nothing was asked: this session has no project, and a toolchain is attached to a project.',
        );
      }
      const { entry, replaced } = await proposeChange(
        { userId, agentId, sessionId },
        {
          kind: 'toolchain',
          targetId: null,
          reason,
          fields: { agentId, projectId: session.projectId, toolchain, version },
        },
      ).catch((error: unknown) => {
        throw asToolError(error);
      });
      return {
        changeId: entry.id,
        text: submittedText(entry.id, entry.targetName, replaced),
      };
    },
  };
};
