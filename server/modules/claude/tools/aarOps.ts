import type { StoredAar } from '../../../../shared/validation/Aar';

/*
 * The ops behind the after action review tools (board/aar.ts), part of HubOps (contract.ts).
 */
export interface AarOps {
  // the plan's pack and questions, for its leader or a lead of it
  aarRead: (planId: number) => Promise<string>;
  // stores the leader's answers after checking every quote against the pack compiled now
  aarSubmit: (request: { planId: number; answers: unknown }) => Promise<StoredAar>;
}
