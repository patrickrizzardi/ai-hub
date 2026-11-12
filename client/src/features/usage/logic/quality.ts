import { weeklyWindowStartMs } from '@shared/utils/weeklyWindow';
import { VERIFY_FAIL_LIMIT } from '@shared/validation/Board';
import type {
  QualityCard,
  QualityLens,
  QualityWorker,
  RecurringFinding,
} from '@shared/validation/UsageCards';

import type { AgentInfo } from './agentInfos';
import { modelChips } from './agentInfos';
import type { Chip, DataColumn } from './tableColumns';
import { figureColumns } from './tableColumns';

/*
 * The Quality tab's tables as data (docs/mockups/usage.html, `tabQuality`): how often each worker's
 * cards come back from review, what each verifier lens finds, and which findings recur against
 * which worker. Every figure is the server's (shared/validation/UsageCards.ts,
 * `UsageQualitySchema`); where the mockup's wording differed from that contract's (a card goes up to
 * the owner after 3 failed rounds, not 4; the hub records no green-check runs), the text here
 * follows the contract.
 */

const WEEK_MS = 7 * 24 * 3_600_000;

/** The columns of the rework-per-worker table, in the mockup's order. */
export const workerColumns: Array<DataColumn<QualityWorker>> = [
  { key: 'name', label: 'Worker', format: 'text', value: (row) => row.name },
  {
    key: 'tasks',
    label: 'Tasks',
    format: 'count',
    tip: 'Cards it worked whose first review fell in this range',
    value: (row) => row.tasks,
  },
  {
    key: 'done',
    label: 'Done',
    format: 'count',
    defaultOn: false,
    tip: 'Those of its cards that are done now',
    value: (row) => row.done,
  },
  {
    key: 'firstPass',
    label: 'First pass',
    format: 'rate',
    tip: 'Share of its done cards that no review round failed',
    value: (row) => row.firstPass,
  },
  {
    key: 'byRound2',
    label: 'By round 2',
    format: 'rate',
    tip: 'Share of its done cards with at most one failed review round',
    value: (row) => row.byRound2,
  },
  {
    key: 'needsOwner',
    label: 'Needs you',
    format: 'count',
    tip: `Its cards that went up to you after ${VERIFY_FAIL_LIMIT} failed review rounds and still wait on you`,
    value: (row) => row.needsOwner,
  },
  ...figureColumns<QualityWorker>({
    key: 'rounds',
    name: 'Rounds',
    spread: (row) => row.rounds,
    format: 'n1',
    on: ['avg'],
    tip: 'review rounds per card, over all its cards',
  }),
  ...figureColumns<QualityWorker>({
    key: 'findings',
    name: 'Findings',
    spread: (row) => row.findings.perTask,
    total: (row) => row.findings.total,
    format: 'n1',
    on: ['total', 'avg'],
    tip: 'findings per card, every round counted',
  }),
  ...figureColumns<QualityWorker>({
    key: 'toPass',
    name: 'To pass',
    spread: (row) => row.toPassSecs,
    format: 'secs',
    on: ['median', 'p95'],
    tip: 'time from a done card’s first review to the end of the first round in which every verifier passed; a card its leader accepted without a passing round has none',
  }),
  ...figureColumns<QualityWorker>({
    key: 'tokens',
    name: 'Worker tokens',
    spread: (row) => row.workerTokens.perTask,
    total: (row) => row.workerTokens.total,
    format: 'tokens',
    on: ['avg'],
    tip: 'the worker’s own tokens per card, every round of fixes included, on any account; a turn counts for the card the worker held while it ran, even when that turn sent the card to review',
  }),
];

export const workerChips: Array<Chip<QualityWorker>> = [
  { id: 'all', label: 'All' },
  {
    id: 'needsOwner',
    label: 'Has cards waiting on you',
    tip: `Cards that went up to you after ${VERIFY_FAIL_LIMIT} failed review rounds and still wait on you`,
    keeps: (row) => row.needsOwner > 0,
  },
];

/** The columns of the reviewer-yield table, in the mockup's order. */
export const reviewerColumns: Array<DataColumn<QualityLens>> = [
  { key: 'name', label: 'Lens', format: 'text', value: (row) => row.lens },
  {
    key: 'runs',
    label: 'Runs',
    format: 'count',
    tip: 'Verifier runs that started in this range, whatever their verdict',
    value: (row) => row.runs,
  },
  {
    key: 'finished',
    label: 'Finished',
    format: 'count',
    defaultOn: false,
    tip: 'Runs that gave a verdict, pass or fail. A run that ended without one, or could not start, is not finished and is in no rate over finished runs',
    value: (row) => row.finished,
  },
  {
    key: 'findings',
    label: 'Findings',
    format: 'count',
    tip: 'Problems the reviewer reported, every round counted',
    value: (row) => row.findings,
  },
  {
    key: 'perRun',
    label: 'Per run',
    menuLabel: 'Findings per run',
    format: 'n2',
    tip: 'Findings divided by finished runs',
    value: (row) => row.perRun,
  },
  {
    key: 'foundAny',
    label: 'Found any',
    format: 'rate',
    tip: 'Share of finished runs that reported at least one finding',
    value: (row) => row.foundAny,
  },
  {
    key: 'rounds',
    label: 'Rounds',
    format: 'n1',
    tip: 'On the cards it reviewed, how many rounds it ran up to and including the first it passed (all of them when it never passed), on average',
    value: (row) => row.rounds,
  },
  {
    key: 'inRound1',
    label: 'In round 1',
    format: 'rate',
    tip: 'Share of its findings raised in a card’s first round; the rest it raised only on a later round',
    value: (row) => row.inRound1,
  },
  {
    key: 'tokensPerFinding',
    label: 'Tokens per finding',
    format: 'tokens',
    tip: 'Its tokens divided by its findings',
    value: (row) => row.tokensPerFinding,
  },
  {
    key: 'findingsPerMTokens',
    label: 'Per M tokens',
    menuLabel: 'Findings per million tokens',
    format: 'n1',
    defaultOn: false,
    value: (row) => row.findingsPerMTokens,
  },
  {
    key: 'tokens',
    label: 'Tokens',
    format: 'tokens',
    defaultOn: false,
    tip: 'The verifier sessions’ whole usage, on any account',
    value: (row) => row.tokens,
  },
  {
    key: 'secs',
    label: 'Time',
    format: 'secs',
    defaultOn: false,
    value: (row) => row.secs,
  },
];

/**
 * The reviewer table's chips: All, and one for each model an agent that ran the lens uses. A lens
 * names its agents rather than holding their ids, so the models come by name from the Agents lens;
 * until it is read only All is offered.
 */
export const reviewerChips = (
  models: ReadonlyMap<string, AgentInfo['model']> | null,
): Array<Chip<QualityLens>> => [
  { id: 'all', label: 'All' },
  ...(models === null
    ? []
    : modelChips<QualityLens>([...models.values()], (row) =>
        row.agents.flatMap((name) => {
          const model = models.get(name);
          return model === undefined ? [] : [model];
        }),
      )),
];

/** A recurring finding's row key: the same text from another reviewer or against another worker is another row. */
export const recurringKey = (row: RecurringFinding): string =>
  `${row.reviewer.id}:${row.worker.id}:${row.text}`;

/** The recurring table's chips: All, one for each worker the findings were raised against, then by direction. */
export const recurringChips = (
  rows: ReadonlyArray<RecurringFinding>,
): Array<Chip<RecurringFinding>> => {
  const workers = [...new Set(rows.map((row) => row.worker.name))];
  return [
    { id: 'all', label: 'All' },
    ...workers.map((name): Chip<RecurringFinding> => ({
      id: `worker:${name}`,
      label: name,
      tip: `Raised against ${name}’s cards`,
      keeps: (row) => row.worker.name === name,
    })),
    {
      id: 'falling',
      label: 'Falling',
      tip: 'Fewer in the last two weeks than the two before',
      keeps: (row) => row.change < 0,
    },
    {
      id: 'rising',
      label: 'Rising',
      tip: 'More in the last two weeks than the two before',
      keeps: (row) => row.change > 0,
    },
    {
      id: 'changed',
      label: 'After a definition change',
      tip: 'Findings raised against a worker whose definition changed (an approved library change) after the finding was first raised',
      keeps: (row) => row.definitionChange !== null,
    },
  ];
};

/**
 * Where the account's weekly window holding `now` starts: the server's own rule
 * (shared/utils/weeklyWindow.ts), which rolls a reset that has passed forward, so a page left open
 * past a reset puts recurring findings in the same weeks the server does. The last four weeks of
 * `perWeek` are this window and the three before it.
 */
export const weekWindowStart = (weekResetsAt: string | null, now: number): number =>
  weeklyWindowStartMs(weekResetsAt === null ? null : Date.parse(weekResetsAt), now);

/**
 * Which of the last four weeks (0 the oldest, 3 the newest) a moment falls in; null when it is
 * before the four weeks begin or after now.
 */
export const weekOf = (at: string, windowStart: number, now: number): number | null => {
  const time = Date.parse(at);
  const first = windowStart - 3 * WEEK_MS;
  if (time < first || time > now) {
    return null;
  }
  return Math.min(3, Math.floor((time - first) / WEEK_MS));
};

/**
 * What a worker's definition change split a finding's weeks into: the times raised in the weeks
 * before the change's week, and in that week and after. A change before the four weeks began splits
 * nothing (every week is after it); `week` is null then.
 */
export const aroundChange = (
  perWeek: ReadonlyArray<number>,
  week: number | null,
): { readonly before: number | null; readonly since: number } => {
  const total = (weeks: ReadonlyArray<number>): number =>
    weeks.reduce((held, one) => held + one, 0);
  return week === null
    ? { before: null, since: total(perWeek) }
    : { before: total(perWeek.slice(0, week)), since: total(perWeek.slice(week)) };
};

export interface CardLine {
  readonly key: string;
  readonly name: string;
  readonly figure: string;
  readonly more?: string;
}

/** Where a card stands, if that needs saying beside its figures: it waits on the owner, or the verifiers are reading it. */
const standing = (card: QualityCard): string | null => {
  if (card.waitsOnOwner) {
    return 'waits on you';
  }
  return card.status === 'needsReview' || card.status === 'inReview' ? 'in review' : null;
};

/** A card in a worker's list: its rounds and findings, its plan, and where it stands if that needs saying. */
export const cardLine = (card: QualityCard): CardLine => {
  const more = [card.plan, standing(card)].filter((part) => part !== null).join(' · ');
  return {
    key: String(card.id),
    name: card.title,
    figure: `${card.rounds} rd · ${card.findings} found`,
    ...(more === '' ? {} : { more }),
  };
};

export const qualityTips = {
  firstPass: 'Done cards that no review round failed, over done cards',
  rounds:
    'Review rounds a card took, averaged over every card; a round is one pass of the card’s verifiers over the worker’s work',
  findings: 'Problems the verifiers reported on a card, every round counted',
  reviewToPass:
    'The median, over done cards, of the time from the first review to the end of the first round in which every verifier passed',
} as const;

/** What the tab says about where its figures come from (the side panel with nothing picked). */
export const qualityAbout: ReadonlyArray<string> = [
  'A card counts in the range its first review falls in (the start of its first verifier run). Rounds, verdicts and findings are the verifiers’ own records (taskVerifications); a card’s worker is the agent whose session accepted it from the queue (only its assignee can), so a card sent back to the queue and accepted by another agent counts in both workers’ rows. A move by you, the hub, a leader or a conductor never makes the mover the worker: a card moved into work from backlog, parked, done or cancelled without an accept has no worker until it is queued and accepted again. The hub records no reassignment, so a card reassigned while in work stays with the agent that accepted it. A leader’s own usage is the leader’s, not the card’s. A worker’s turn counts for the card it holds while the card is in inProgress, so a turn that sent its card to review is that card’s. The page cannot show a session that works a card without ever moving it: the hub records nothing for it. A card belongs to the account its worker’s usage ran mostly on, and counts whole there.',
  `A card goes up to you after ${VERIFY_FAIL_LIMIT} failed review rounds. The hub records no green-check runs, so no figure here is a check’s red rate.`,
  'A finding is one entry of a verifier run’s findings; findings are grouped by their exact text, so the same problem worded two ways counts twice. A finished reviewer run is one that gave a pass or fail verdict; a pass with no findings found nothing. A run with no verdict ended without one or could not start: the reason it records is not a finding, and it counts in no rate over finished runs (findings per run, found any) and in no recurring finding, but its tokens and time still count in its lens’s runs, tokens and time, since it spent them. The Spend tab (the Agents lens, the findings tile, the Tasks lens) and Trends count such a run as finished and its reason as a finding, so their findings can be higher than these.',
  'Recurring findings are counted per week over the last four weeks whatever the range, and read back as far as the range’s start or four weeks, whichever is earlier. The definition-change marker comes from the library’s history of approved changes to the worker’s definition; a definition you edited directly is not in that history, so it can carry no marker.',
];
