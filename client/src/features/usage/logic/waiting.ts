import { VERIFY_FAIL_LIMIT } from '@shared/validation/Board';
import type {
  WaitingBlock,
  WaitingCard,
  WaitingEvent,
  WaitingFigures,
  WaitingRow,
  WaitStatus,
} from '@shared/validation/UsageCards';
import { waitStatuses } from '@shared/validation/UsageCards';

import { statusLabels } from '@/lib/cards';

import { formatUsageSecs } from './format';
import type { Chip, DataColumn } from './tableColumns';
import { figureColumns } from './tableColumns';

/*
 * The Waiting tab's tables as data (docs/mockups/usage.html, `tabWaiting`): where cards spend their
 * time, per worker and per plan, and every block with whom it waited on. Every figure is the
 * server's (shared/validation/UsageCards.ts, `UsageWaitingSchema`); where the mockup's wording
 * differed from that contract's, the text here follows the contract.
 */

export const NO_WORKER_KEY = 'no-worker';
export const NO_PLAN_KEY = 'no-plan';

/**
 * A table's rows: each worker's or plan's, then the cards that have none as a row of their own
 * when there are any, so the rows account for every card the tiles count. That row has figures and
 * no list of cards.
 */
export const groupRows = (
  rows: ReadonlyArray<WaitingRow>,
  unassigned: WaitingFigures | null,
  key: string,
  name: string,
): Array<WaitingRow> => [
  ...rows,
  ...(unassigned === null
    ? []
    : [{ key, name, status: null, ...unassigned, list: [], moreCards: 0 }]),
];

const statusNames: Readonly<Record<WaitStatus, string>> = {
  queued: 'Queued',
  inProgress: 'In progress',
  needsReview: 'Needs review',
  inReview: 'In review',
  blockedOwner: 'Blocked on you',
  blockedLead: 'Blocked on the lead',
  backlog: 'Backlog',
  parked: 'Parked',
};

/** What each status is, for a column's tooltip ("time its cards spent …"). */
const statusWhat: Readonly<Record<WaitStatus, string>> = {
  queued: 'queued, waiting for their turn or for a card they depend on',
  inProgress: 'in progress, with the worker',
  needsReview: 'in needs review, done by the worker and not yet with the verifiers',
  inReview: 'in review, with the verifiers reading the round',
  blockedOwner:
    'blocked on you: your approval or rejection ended the block, or it is the card’s latest block and the card waits on you now',
  blockedLead:
    'blocked on the lead: every other block, the lead’s, the hub’s or the latest of a card that waits on its lead',
  backlog: 'in the backlog',
  parked: 'parked',
};

/** The variants a status's time shows at first; the rest are in the Columns menu. */
const statusOn: Readonly<Record<WaitStatus, ReadonlyArray<'total' | 'avg'>>> = {
  queued: ['avg'],
  inProgress: ['avg'],
  needsReview: ['avg'],
  inReview: ['avg'],
  blockedOwner: ['total', 'avg'],
  blockedLead: [],
  backlog: [],
  parked: [],
};

/** The columns of the per-worker and the per-plan table, in the mockup's order. */
export const waitingColumns = (kind: 'worker' | 'plan'): Array<DataColumn<WaitingRow>> => [
  {
    key: 'name',
    label: kind === 'worker' ? 'Worker' : 'Plan',
    format: 'text',
    value: (row) => row.name,
  },
  {
    key: 'cards',
    label: 'Cards',
    format: 'count',
    tip: 'Cards with time in this range, or that reached done in it',
    value: (row) => row.cards,
  },
  {
    key: 'done',
    label: 'Done',
    format: 'count',
    tip: 'Cards that reached done in this range; a card done twice counts once',
    value: (row) => row.done,
  },
  ...figureColumns<WaitingRow>({
    key: 'cycle',
    name: 'Cycle',
    spread: (row) => row.cycleSecs,
    format: 'secs',
    on: ['avg', 'median', 'p95'],
    tip: 'from a card’s creation to its latest move to done, for the cards done in this range',
  }),
  ...waitStatuses.flatMap((status) =>
    figureColumns<WaitingRow>({
      key: status,
      name: statusNames[status],
      spread: (row) => row.statuses[status].perCard,
      total: (row) => row.statuses[status].total,
      format: 'secs',
      on: statusOn[status],
      tip: `time its cards spent ${statusWhat[status]}, within this range`,
    }),
  ),
];

/** Whether a plan is still open: neither done, cancelled nor parked. */
export const planActive = (row: WaitingRow): boolean =>
  row.status !== null &&
  row.status !== 'done' &&
  row.status !== 'cancelled' &&
  row.status !== 'parked';

export const planChips: Array<Chip<WaitingRow>> = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active', keeps: planActive },
  { id: 'done', label: 'Done', keeps: (row) => row.status === 'done' },
];

/** A block's row key: its card and the moment it was blocked. */
export const blockKey = (block: WaitingBlock): string => `${block.task.id}:${block.at}`;

export const blockOnLabel = (block: WaitingBlock): string =>
  block.on === 'owner' ? 'You' : 'The lead';

export const blockColumns: Array<DataColumn<WaitingBlock>> = [
  { key: 'name', label: 'Card', format: 'text', value: (row) => row.task.title },
  { key: 'plan', label: 'Plan', format: 'text', value: (row) => row.plan },
  {
    key: 'on',
    label: 'On',
    format: 'text',
    tip: 'You, when your approval or rejection ended it, or when it is the card’s latest block and the card waits on you now',
    value: blockOnLabel,
  },
  { key: 'reason', label: 'Reason', format: 'text', wide: true, value: (row) => row.reason },
  {
    key: 'blocked',
    label: 'Blocked',
    format: 'when',
    tip: 'When the card was blocked',
    value: (row) => Date.parse(row.at),
  },
  {
    key: 'waited',
    label: 'Waited',
    format: 'secs',
    tip: 'Until it was unblocked, or until now; the whole block, not cut to the range',
    value: (row) => row.secs,
  },
];

export const blockChips: Array<Chip<WaitingBlock>> = [
  { id: 'all', label: 'All' },
  { id: 'you', label: 'On you', keeps: (row) => row.on === 'owner' },
  { id: 'lead', label: 'On the lead', keeps: (row) => row.on === 'lead' },
  { id: 'now', label: 'Waiting now', keeps: (row) => row.open },
];

/**
 * What a card in a worker's or plan's list shows beside its title: its cycle time (and its status
 * under it), that it waits on you, or its status.
 */
export const cardFigure = (card: WaitingCard): { figure: string; more?: string } => {
  if (card.cycleSecs !== null) {
    return { figure: formatUsageSecs(card.cycleSecs), more: statusLabels[card.status] };
  }
  return { figure: card.waitsOnOwner ? 'waits on you' : statusLabels[card.status] };
};

/** Who made a move in a card's history: the owner by name, the hub, an agent by name (null: deleted). */
export const actorLabel = (event: WaitingEvent): string => {
  if (event.actorKind === 'hub') {
    return 'Hub';
  }
  if (event.actorName !== null) {
    return event.actorName;
  }
  return event.actorKind === 'agent' ? 'A deleted agent' : 'The owner';
};

/** A move in a card's history: "Backlog → Queued", or just where a card began. */
export const moveLabel = (event: WaitingEvent): string =>
  event.fromStatus === null
    ? statusLabels[event.toStatus]
    : `${statusLabels[event.fromStatus]} → ${statusLabels[event.toStatus]}`;

export const waitingTips = {
  waitingNow: 'Cards blocked until you decide',
  blockedOnYou: 'Time cards spent blocked on your decision in this range, added up',
  cycle: 'From a card’s creation to its latest move to done, for the cards done in this range',
  finished: 'Cards that reached done in this range',
} as const;

/** What the tab says about where its figures come from (the side panel with nothing picked). */
export const waitingAbout: ReadonlyArray<string> = [
  'Every figure here comes from the board’s history (taskEvents): each status change, when, and who made it. A block counts as on you when your approval or rejection ended it, or when it is the card’s latest block and the card waits on you now; every other block counts as on the lead. A card goes up to you after ' +
    `${VERIFY_FAIL_LIMIT} failed review rounds.`,
  'Cycle time runs from a card’s creation to its latest move to done in the range, so it includes the time it sat queued behind earlier cards. Backlog and parked time are shown so a card’s status times add up to its life, which runs from its first event to done or cancelled.',
  'A card belongs to the account its worker’s usage ran mostly on, and counts whole there. A card’s worker is the agent whose session accepted it from the queue (only its assignee can), so a card sent back to the queue and accepted by another agent counts in both workers’ rows. A move by you, the hub, a leader or a conductor never makes the mover the worker: a card moved into work from backlog, parked, done or cancelled without an accept has no worker until it is queued and accepted again. The hub records no reassignment, so a card reassigned while in work stays with the agent that accepted it. A session that works a card without ever moving it is not shown: the hub records nothing for it. An average, median or 95th percentile is per card, over every card of the row, a card that spent no time in a status counting as 0.',
];
