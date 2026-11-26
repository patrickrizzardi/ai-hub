import type { BoardToolReason, TaskStatus } from '@shared/validation/Board';
import { taskStatuses } from '@shared/validation/Board';

import { statusLabels } from '@/lib/cards';

/** What the agent hears about after it hands a card off, by Default watch value. */
export const watchText = {
  task: 'Just that card. Every time the card it handed off changes status, it hears about it. Nothing else in the plan reaches it.',
  plan: 'The whole plan. Every time any card in that card’s plan changes status, it hears about it, including cards it never handed off. A card with no plan is watched by itself.',
} as const;

/** Which cards the agent can see, by Read access value. */
export const scopeText = {
  reach:
    'Cards it created or holds, the cards those wait on, cards held by agents it leads, and cards in the statuses it holds a grant on.',
  all: 'Every card on every board, whoever holds it.',
} as const;

/** What a grant on each status lets the agent do, in one line. */
export const statusPurpose: Record<TaskStatus, string> = {
  backlog: 'Triage new cards: queue, park or drop them',
  queued: 'Re-route or hold cards waiting to start',
  inProgress: 'Pull a card off whoever is working it',
  needsReview: 'Pick up finished cards for review',
  inReview: 'Close a review: pass it to done or send it back',
  blocked: 'Unblock stuck cards',
  parked: 'Wake parked cards before their trigger fires',
  done: 'Reopen finished cards',
  cancelled: 'Revive dropped cards',
};

/** The statuses in board order, which is the order the grant rows and the tooltip list them. */
export const inBoardOrder = (grants: ReadonlyArray<TaskStatus>): Array<TaskStatus> =>
  taskStatuses.filter((status) => grants.includes(status));

/** Why a tool the board settings hold cannot be unticked on the Tools tab, naming the holding setting. */
export const boardLockTip = (by: BoardToolReason, grants: ReadonlyArray<TaskStatus>): string => {
  if (by === 'admin') {
    return "Ticked by this agent's board admin switch on the Board tab. To untick it, turn that switch off first.";
  }
  return by === 'scope'
    ? "Ticked by this agent's read access all on the Board tab. To untick it, remove that setting first."
    : `Ticked by this agent's grants (${inBoardOrder(grants)
        .map((status) => statusLabels[status])
        .join(
          ', ',
        )}) on the Board tab. To untick it, remove ${grants.length === 1 ? 'that grant' : 'those grants'} first.`;
};
