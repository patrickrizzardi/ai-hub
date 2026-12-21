import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { recordSetupCall } from '../proofSetup';
import { ServicesError } from '../services/errors';
import { serviceProjectTools } from '../services/services';
import type { Target } from '../services/projectTools';
import { stillGranted } from './hubGrant';
import { ownedSession } from './sessions';

/*
 * The hub operations behind services_status and services_start (claude/tools/services.ts), bound to
 * the calling session, its user and its agent. The project is the session's own, read from its row
 * on every call (so a change_project is followed), and nothing about which project, instance or
 * attachment is the model's to name: the tools take no id, and `service` only narrows the choice
 * among the project's own attachments (services/projectTools.ts, which loads every row for the
 * project and the user together). Each call checks the grant again (hubGrant.ts stillGranted), so
 * unticking a tool on the agent refuses its next call.
 *
 * Starting goes through the instances' one door, takes no lease of its own and drops none of the
 * running step's (services/projectTools.ts says why), and waits no longer than the run's tool
 * limit (settings.ts waitMs) so the answer arrives before the CLI's own timeout does; a start
 * still going then carries on. The call's abort (its Stop, or the CLI's timeout) ends the wait at
 * once with a refusal, and a start already under way goes on for anyone else waiting on it.
 */

export const servicesOps = (
  caller: HubCaller & { agentId: number },
  limits: HubToolLimits,
): Pick<HubOps, 'services'> => {
  const { userId, sessionId } = caller;

  // The session's project, from its row now: null for a session in no project.
  const targetOf = async (): Promise<Target> => {
    const session = await ownedSession(userId, sessionId);
    return {
      userId,
      sessionId,
      projectId: session.noProject ? null : session.projectId,
    };
  };

  // A refusal of the services module is written to be shown; anything else reaches the agent as the
  // fixed text of failure().
  const shown = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ServicesError) throw new HubToolError(error.message);
      throw error;
    }
  };

  return {
    services: {
      status: async () => {
        await stillGranted(caller, 'mcp__hub__services_status');
        const target = await targetOf();
        return shown(async () => serviceProjectTools().status(target));
      },
      start: async ({ service, signal }) => {
        await stillGranted(caller, 'mcp__hub__services_start');
        const target = await targetOf();
        const startedAt = new Date();
        let isError = true;
        try {
          const answer = await shown(async () =>
            serviceProjectTools().start(target, { service, signal, waitMs: limits.waitMs }),
          );
          isError = false;
          return answer;
        } catch (error) {
          if (signal?.aborted === true) {
            throw new HubToolError(
              'This call was stopped before the services answered. A start already under way goes on; services_status shows where it is.',
            );
          }
          throw error;
        } finally {
          await recordSetupCall({
            sessionId,
            phase: 'services_start',
            toolUseId: `hub:services_start:${crypto.randomUUID()}`,
            startedAt,
            durationMs: Date.now() - startedAt.getTime(),
            isError,
          }).catch((error: unknown) => {
            console.error(`Session ${sessionId}: recording the services_start call failed`, error);
          });
        }
      },
    },
  };
};
