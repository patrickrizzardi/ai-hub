import type { HolderQuery, HoldersAnswer } from '../../../shared/validation/Holders';
import { delegateReach, holdersOf } from '../org';

export const holdersOps = (caller: {
  userId: number;
  agentId: number;
}): { holders: (query: HolderQuery) => Promise<HoldersAnswer> } => ({
  holders: async (query) => {
    const { targets } = await delegateReach(caller.userId, caller.agentId);
    const found = await holdersOf(
      caller.userId,
      targets.map((target) => target.agentId),
      query,
    );
    if (!found.ok) return { ok: false, refusal: found.refusal };
    const holding = new Set(found.agentIds);
    return {
      ok: true,
      agents: targets
        .filter((target) => holding.has(target.agentId))
        .map(({ agentId, name }) => ({ agentId, name })),
    };
  },
});
