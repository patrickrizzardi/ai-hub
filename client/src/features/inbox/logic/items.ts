import type { TaskView } from '@shared/validation/Board';
import type { LibraryChangeEntry } from '@shared/validation/LibraryChange';
import type { ScheduledRunDetail } from '@shared/validation/Scheduler';

import type { NoteCleanup } from '../../notes/api/types';
import type { Answered } from './waiting';

/** What is open in the detail: a library change, a card, a notes cleanup or a scheduled job's run, whose ids are separate number spaces. */
export interface Selected {
  readonly kind: 'change' | 'approval' | 'cleanup' | 'scheduled';
  readonly id: number;
}

/** One row of the list. */
export type InboxItem =
  | {
      readonly kind: 'change';
      readonly id: number;
      /** When it entered the list: sorts the rows newest first. */
      readonly at: string;
      readonly entry: LibraryChangeEntry;
    }
  | {
      readonly kind: 'approval';
      readonly id: number;
      readonly at: string;
      /** The card as it asked. */
      readonly asked: TaskView;
      readonly answered: Answered | null;
    }
  | {
      readonly kind: 'cleanup';
      readonly id: number;
      /** When it entered the list: proposed for an open one, decided for a decided one. */
      readonly at: string;
      readonly cleanup: NoteCleanup;
    }
  | {
      readonly kind: 'scheduled';
      readonly id: number;
      /** When the run reported: sorts the rows newest first. */
      readonly at: string;
      readonly run: ScheduledRunDetail;
    };

/** Whether `item` is the one `selected` names. */
export const isSelected = (item: InboxItem, selected: Selected | null): boolean =>
  selected !== null && selected.kind === item.kind && selected.id === item.id;

/** The card row `selected` names, waiting or answered, if the list holds it. */
export const findApproval = (
  items: ReadonlyArray<InboxItem>,
  selected: Selected | null,
): Extract<InboxItem, { kind: 'approval' }> | undefined => {
  for (const item of items) {
    if (item.kind === 'approval' && selected?.kind === 'approval' && item.id === selected.id) {
      return item;
    }
  }
  return undefined;
};

/** The cleanup `selected` names: open, or decided. */
export const findCleanup = (
  cleanups: ReadonlyArray<NoteCleanup>,
  selected: Selected | null,
): NoteCleanup | undefined =>
  selected?.kind === 'cleanup' ? cleanups.find((one) => one.id === selected.id) : undefined;

/** The scheduled run `selected` names: waiting or read. */
export const findScheduled = (
  runs: ReadonlyArray<ScheduledRunDetail>,
  selected: Selected | null,
): ScheduledRunDetail | undefined =>
  selected?.kind === 'scheduled' ? runs.find((one) => one.id === selected.id) : undefined;

const newestFirst = (a: InboxItem, b: InboxItem): number =>
  Date.parse(b.at) - Date.parse(a.at) || b.id - a.id || a.kind.localeCompare(b.kind);

/**
 * The list's rows: library changes, cards and notes cleanups together, newest first. What waits on the owner is
 * `open`; what was approved, rejected, replaced or answered elsewhere is `decided`.
 */
export const mergeItems = (
  entries: ReadonlyArray<LibraryChangeEntry>,
  cards: ReadonlyArray<TaskView>,
  answered: ReadonlyArray<Answered>,
  more: {
    readonly cleanups?: {
      readonly open: ReadonlyArray<NoteCleanup>;
      readonly decided: ReadonlyArray<NoteCleanup>;
    };
    /** The scheduled jobs' reports waiting on the owner, and the ones Done moved to Read. */
    readonly scheduled?: {
      readonly open: ReadonlyArray<ScheduledRunDetail>;
      readonly read: ReadonlyArray<ScheduledRunDetail>;
    };
  } = {},
): { open: Array<InboxItem>; decided: Array<InboxItem> } => {
  const cleanups = more.cleanups ?? { open: [], decided: [] };
  const scheduled = more.scheduled ?? { open: [], read: [] };
  const scheduledItem = (run: ScheduledRunDetail): InboxItem => ({
    kind: 'scheduled',
    id: run.id,
    at: run.settledAt ?? run.dueAt,
    run,
  });
  const changes = entries.map((entry): InboxItem => ({
    kind: 'change',
    id: entry.id,
    at: entry.createdAt,
    entry,
  }));
  const waiting = cards.map((asked): InboxItem => ({
    kind: 'approval',
    id: asked.id,
    at: asked.statusChangedAt,
    asked,
    answered: null,
  }));
  const gone = answered.map((one): InboxItem => ({
    kind: 'approval',
    id: one.asked.id,
    at: one.at,
    asked: one.asked,
    answered: one,
  }));
  const cleanup = (one: NoteCleanup, at: string): InboxItem => ({
    kind: 'cleanup',
    id: one.id,
    at,
    cleanup: one,
  });
  const open = [
    ...changes.filter((item) => item.kind === 'change' && item.entry.status === 'pending'),
    ...waiting,
    ...cleanups.open.map((one) => cleanup(one, one.proposedAt ?? one.createdAt)),
    ...scheduled.open.map(scheduledItem),
  ];
  const decided = [
    ...changes.filter((item) => item.kind === 'change' && item.entry.status !== 'pending'),
    ...gone,
    ...cleanups.decided.map((one) => cleanup(one, one.decidedAt ?? one.updatedAt)),
    ...scheduled.read.map(scheduledItem),
  ];
  return { open: open.sort(newestFirst), decided: decided.sort(newestFirst) };
};
