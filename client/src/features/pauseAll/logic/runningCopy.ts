import type { BarCounts } from './pauseView';

type CapacityState = 'nothing' | 'normal' | 'full' | 'over';

export interface Capacity {
  readonly state: CapacityState;
  readonly limit: number;
  readonly over: number;
}

export const capacityOf = (running: number, limit: number): Capacity => {
  if (running === 0) return { state: 'nothing', limit, over: 0 };
  if (running > limit) return { state: 'over', limit, over: running - limit };
  return { state: running === limit ? 'full' : 'normal', limit, over: 0 };
};

export interface Copy {
  readonly lead: string;
  readonly rest: string;
}

const plural = (count: number, one: string, many = `${one}s`): string => (count === 1 ? one : many);

const LEAD_WOKE_ONE = 'A lead woke up to answer a question from one of its own agents.';
const LEADS_WOKE_MANY = 'Leads woke up to answer questions from their own agents.';

export const totalCopyOf = (running: number, { state, limit, over }: Capacity): Copy => {
  if (state === 'nothing') {
    return {
      lead: 'No agent is working right now.',
      rest: `Up to ${limit} can work at once (Settings › Capacity).`,
    };
  }
  if (state === 'full') {
    return {
      lead: `Full: ${running} working, the most allowed at once.`,
      rest: `A new agent can't start until one finishes. A lead can still wake to answer its own agents, so this may briefly read ${limit + 1} of ${limit}.`,
    };
  }
  if (state === 'over') {
    return {
      lead: `${running} working: ${over} over your limit of ${limit}.`,
      rest: `That's on purpose and short-lived. ${over === 1 ? LEAD_WOKE_ONE : LEADS_WOKE_MANY} If it had to wait for a free place, the lead and its agents would wait on each other forever. The count drops back once the lead has answered.`,
    };
  }
  return {
    lead: `${running} ${plural(running, 'agent is', 'agents are')} working right now.`,
    rest: `Your limit is ${limit} at once (Settings › Capacity). Paused agents don't count. It can briefly go over the limit: a lead always wakes to answer its own agents, so they never get stuck waiting on each other.`,
  };
};

export const leadsCopyOf = (leads: number): Copy => ({
  lead: `${leads} ${plural(leads, 'lead')} running.`,
  rest: 'A lead is an agent that handed work to agents of its own. While it waits for their reports it still counts as running.',
});

export const agentsCopyOf = (agents: number): Copy => ({
  lead: `${agents} ${plural(agents, 'agent')} running`,
  rest:
    agents === 1
      ? "that hasn't handed work to anyone: it's doing the work itself."
      : "that haven't handed work to anyone: they're doing the work themselves.",
});

export const pausedCopyOf = (paused: number): Copy =>
  paused === 0
    ? {
        lead: 'Nothing paused.',
        rest: "Paused agents hold until resumed and don't count toward the limit.",
      }
    : {
        lead: `${paused} paused,`,
        rest:
          paused === 1
            ? "by you or by a lead. It holds until resumed, and it doesn't count toward the limit."
            : "by you or by a lead. They hold until resumed, and they don't count toward the limit.",
      };

export const stoppedCopyOf = (stopped: number): Copy => ({
  lead: `${stopped} stopped:`,
  rest:
    stopped === 1
      ? "its step was cut short. It holds until you resume it, and it doesn't count toward the limit."
      : "their steps were cut short. They hold until you resume them, and they don't count toward the limit.",
});

export const waitingCopyOf = (waiting: number): Copy =>
  waiting === 0
    ? {
        lead: 'No messages waiting.',
        rest: 'Messages for a paused agent wait here until it resumes.',
      }
    : {
        lead: `${waiting} ${plural(waiting, 'message')} waiting`,
        rest: 'for paused agents. Each agent gets its messages, in order, when it resumes.',
      };

export const sheetLines = {
  leads:
    'Agents that handed work to agents of their own. Waiting for reports still counts as running.',
  agents: 'Doing the work themselves.',
  paused: "Holds until resumed. Doesn't count toward the limit.",
  stopped: "Its step was cut short. Holds until you resume it. Doesn't count toward the limit.",
  noWaiting: 'No messages waiting for paused agents.',
  waiting: 'Held for paused agents. Each gets its messages, in order, when it resumes.',
} as const;

export const meterSharesOf = (
  { leads, agents, running }: Pick<BarCounts, 'leads' | 'agents' | 'running'>,
  limit: number,
): { readonly leads: number; readonly agents: number } => {
  const whole = Math.max(running, limit);
  return { leads: leads / whole, agents: agents / whole };
};
