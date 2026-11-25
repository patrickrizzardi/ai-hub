import type { SessionHold } from '@shared/validation/AgentControls';

/*
 * What a hold says about itself, built from the hold's owner (SessionView.hold): "you" when the
 * owner's hold stands, else the agent whose pause_agent or stop_agent set it. A name always comes
 * from the agent's own record (`agentLabel`), never from a fixed string.
 */

/** "Planner #31": an agent's name and id, as the hub writes it everywhere. */
export type AgentLabel = (agentId: number) => string;

/** Who set the hold: "you", "Planner #31", or "an agent" when the hub did not record which. */
export const setterOf = (hold: SessionHold, agentLabel: AgentLabel): string => {
  if (hold.owner) return 'you';
  return hold.agentId === null ? 'an agent' : agentLabel(hold.agentId);
};

/** "Paused by you" / "Stopped by Planner #31". */
export const holdTitle = (hold: SessionHold, agentLabel: AgentLabel): string =>
  `${hold.stopped ? 'Stopped' : 'Paused'} by ${setterOf(hold, agentLabel)}`;

/** The row's step line while held: who set it, and who can release it. */
export const holdRowLine = (hold: SessionHold, agentLabel: AgentLabel): string =>
  hold.owner
    ? `${holdTitle(hold, agentLabel)} · its lead can’t resume it`
    : `${holdTitle(hold, agentLabel)} · stays paused after Resume all`;

/**
 * The line under the header's verbs: a hold you set cannot be released by its lead, a hold an agent
 * set can be released by you and by the leads above it (`leads`, nearest first, as labels).
 */
export const holdLockLine = (
  hold: SessionHold,
  leads: ReadonlyArray<string>,
): { readonly locked: boolean; readonly text: string } => {
  const [nearest] = leads;
  if (hold.owner) {
    if (hold.stopped) {
      const lead = nearest === undefined ? '' : `; ${nearest} can’t`;
      return {
        locked: true,
        text: `Only you can resume it${lead}. On Resume it carries on, told it was stopped mid-step.`,
      };
    }
    return {
      locked: true,
      text:
        nearest === undefined
          ? 'Only you can resume it.'
          : `Only you can resume it. Its lead, ${nearest}, can’t: its messages and dispatches wait here in order.`,
    };
  }
  return {
    locked: false,
    text:
      leads.length === 0
        ? 'You can resume it. Resume all leaves it paused.'
        : `You or its leads (${leads.join(', ')}) can resume it. Resume all leaves it paused.`,
  };
};
