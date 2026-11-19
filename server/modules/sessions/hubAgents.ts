import type { DispatchTargetEntry, HubCaller, HubOps } from '../claude/tools/contract';
import { DEFAULT_MAX_TURNS } from '../../../shared/validation/Agent';
import Agent from '../../database/models/Agent';
import { delegateReach } from '../org/reach';
import { launchableProjects } from '../projects/launch';

/*
 * The hub operation behind list_agents (claude/tools/listAgents.ts), bound to the calling session's
 * user and agent. The agents come from delegateReach, the read dispatchable() in hubOps.ts checks a
 * new dispatch against, so the list and dispatch_agent cannot differ; every target's projects come
 * from one more query (projects/launch.ts launchableProjects).
 */
export const agentsOps = (caller: HubCaller & { agentId: number }): Pick<HubOps, 'agents'> => ({
  agents: async () => {
    const { targets } = await delegateReach(caller.userId, caller.agentId);
    const projects = await launchableProjects(
      caller.userId,
      targets.map((target) => target.agentId),
    );
    const caps = new Map(
      (
        await Agent.findAll({
          attributes: ['id', 'maxTurns'],
          where: { userId: caller.userId, id: targets.map((target) => target.agentId) },
        })
      ).map(({ id, maxTurns }) => [Number(id), maxTurns]),
    );
    return targets.map(
      ({ agentId, name, description, maxRunning, backBrief }): DispatchTargetEntry => {
        const attached = projects.get(agentId);
        return {
          agentId,
          name,
          description,
          projects: attached?.ready ?? [],
          notReady: attached?.notReady ?? [],
          maxRunning,
          maxTurns: caps.get(agentId) ?? DEFAULT_MAX_TURNS,
          backBrief,
        };
      },
    );
  },
});
