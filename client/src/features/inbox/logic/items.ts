import type { TaskView } from '@shared/validation/Board';
import type { LessonView } from '@shared/validation/Lesson';
import type { LibraryChangeEntry } from '@shared/validation/LibraryChange';

import type { NoteCleanup } from '../../notes/api/types';
import type { Answered } from './waiting';

/** What is open in the detail: a library change, a card, a lesson or a notes cleanup, whose ids are separate number spaces. */
export interface Selected {
  readonly kind: 'change' | 'approval' | 'lesson' | 'cleanup';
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
      readonly kind: 'lesson';
      readonly id: number;
      /** When it entered the list: written for an open lesson, dismissed for a decided one. */
      readonly at: string;
      readonly lesson: LessonView;
    }
  | {
      readonly kind: 'cleanup';
      readonly id: number;
      /** When it entered the list: proposed for an open one, decided for a decided one. */
      readonly at: string;
      readonly cleanup: NoteCleanup;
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

/** The lesson `selected` names: open, dismissed, or (once it left both lists) as last seen. */
export const findLesson = (
  lessons: ReadonlyArray<LessonView>,
  seen: Readonly<Record<number, LessonView>>,
  selected: Selected | null,
): LessonView | undefined =>
  selected?.kind === 'lesson'
    ? (lessons.find((lesson) => lesson.id === selected.id) ?? seen[selected.id])
    : undefined;

/** The cleanup `selected` names: open, or decided. */
export const findCleanup = (
  cleanups: ReadonlyArray<NoteCleanup>,
  selected: Selected | null,
): NoteCleanup | undefined =>
  selected?.kind === 'cleanup' ? cleanups.find((one) => one.id === selected.id) : undefined;

const newestFirst = (a: InboxItem, b: InboxItem): number =>
  Date.parse(b.at) - Date.parse(a.at) || b.id - a.id || a.kind.localeCompare(b.kind);

/**
 * The list's rows: library changes, cards, lessons and notes cleanups together, newest first. What waits on the owner is
 * `open`; what was approved, rejected, replaced or answered elsewhere is `decided`.
 */
export const mergeItems = (
  entries: ReadonlyArray<LibraryChangeEntry>,
  cards: ReadonlyArray<TaskView>,
  answered: ReadonlyArray<Answered>,
  more: {
    readonly lessons?: {
      readonly open: ReadonlyArray<LessonView>;
      readonly dismissed: ReadonlyArray<LessonView>;
    };
    readonly cleanups?: {
      readonly open: ReadonlyArray<NoteCleanup>;
      readonly decided: ReadonlyArray<NoteCleanup>;
    };
  } = {},
): { open: Array<InboxItem>; decided: Array<InboxItem> } => {
  const lessons = more.lessons ?? { open: [], dismissed: [] };
  const cleanups = more.cleanups ?? { open: [], decided: [] };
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
  const lesson = (one: LessonView, at: string): InboxItem => ({
    kind: 'lesson',
    id: one.id,
    at,
    lesson: one,
  });
  const cleanup = (one: NoteCleanup, at: string): InboxItem => ({
    kind: 'cleanup',
    id: one.id,
    at,
    cleanup: one,
  });
  const open = [
    ...changes.filter((item) => item.kind === 'change' && item.entry.status === 'pending'),
    ...waiting,
    ...lessons.open.map((one) => lesson(one, one.createdAt)),
    ...cleanups.open.map((one) => cleanup(one, one.proposedAt ?? one.createdAt)),
  ];
  const decided = [
    ...changes.filter((item) => item.kind === 'change' && item.entry.status !== 'pending'),
    ...gone,
    ...lessons.dismissed.map((one) => lesson(one, one.updatedAt)),
    ...cleanups.decided.map((one) => cleanup(one, one.decidedAt ?? one.updatedAt)),
  ];
  return { open: open.sort(newestFirst), decided: decided.sort(newestFirst) };
};
