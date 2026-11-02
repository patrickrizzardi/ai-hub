import type { TaskStatus } from '@shared/validation/Board';
import { taskStatuses } from '@shared/validation/Board';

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

interface StatusInfo {
  readonly label: string;
  /** What a grant on this status lets the agent do, in one line. */
  readonly purpose: string;
  /** The status colour dot, as a class so Tailwind sees the whole name. */
  readonly dot: string;
}

export const statusInfo: Record<TaskStatus, StatusInfo> = {
  backlog: {
    label: 'Backlog',
    purpose: 'Triage new cards: queue, park or drop them',
    dot: 'bg-st-backlog',
  },
  queued: {
    label: 'Queued',
    purpose: 'Re-route or hold cards waiting to start',
    dot: 'bg-st-queued',
  },
  inProgress: {
    label: 'In progress',
    purpose: 'Pull a card off whoever is working it',
    dot: 'bg-st-in-progress',
  },
  needsReview: {
    label: 'Needs review',
    purpose: 'Pick up finished cards for review',
    dot: 'bg-st-needs-review',
  },
  inReview: {
    label: 'In review',
    purpose: 'Close a review: pass it to done or send it back',
    dot: 'bg-st-in-review',
  },
  blocked: { label: 'Blocked', purpose: 'Unblock stuck cards', dot: 'bg-st-blocked' },
  parked: {
    label: 'Parked',
    purpose: 'Wake parked cards before their trigger fires',
    dot: 'bg-st-parked',
  },
  done: { label: 'Done', purpose: 'Reopen finished cards', dot: 'bg-st-done' },
  cancelled: { label: 'Cancelled', purpose: 'Revive dropped cards', dot: 'bg-st-cancelled' },
};

/** The statuses in board order, which is the order the grant rows and the tooltip list them. */
export const inBoardOrder = (grants: ReadonlyArray<TaskStatus>): Array<TaskStatus> =>
  taskStatuses.filter((status) => grants.includes(status));

/** Why a tool the board settings hold cannot be unticked on the Tools tab, naming the holding setting. */
export const boardLockTip = (by: 'scope' | 'grants', grants: ReadonlyArray<TaskStatus>): string =>
  by === 'scope'
    ? "Ticked by this agent's read access all on the Board tab. To untick it, remove that setting first."
    : `Ticked by this agent's grants (${inBoardOrder(grants)
        .map((status) => statusInfo[status].label)
        .join(
          ', ',
        )}) on the Board tab. To untick it, remove ${grants.length === 1 ? 'that grant' : 'those grants'} first.`;
