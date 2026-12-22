import { authorKeyOf } from './author';
import type { MarkEvent } from './markEvents';
import type { Submission } from './inbox';
import type { MarkShape, OutsideOverride } from './snapshot';

const UNDO_WINDOW_MS = 10_000;
const UNDO_GRACE_MS = 2_000;

export const withinUndoWindow = (deletedAtMs: number, undoAtMs: number): boolean =>
  undoAtMs - deletedAtMs <= UNDO_WINDOW_MS + UNDO_GRACE_MS;

export interface ViewedMark {
  submission: Submission;
  comment: string;
  shape: MarkShape;
  editedAt: string | null;
  editedByOwner: boolean;
}

export interface FoldState {
  comment: string;
  shape: MarkShape;
  deleted: boolean;
  deletedByViewerAtMs: number | null;
  editedAt: string | null;
  editedByOwner: boolean;
}

const startOf = (submission: Submission, override: OutsideOverride | undefined): FoldState => ({
  comment: override?.comment ?? submission.comment,
  shape: override?.shape ?? submission.shape,
  deleted: override?.deleted ?? false,
  deletedByViewerAtMs: null,
  editedAt: override?.editedAt ?? null,
  editedByOwner: override?.editedByOwner ?? false,
});

const applyEvent = (state: FoldState, event: MarkEvent): FoldState => {
  const atMs = Date.parse(event.createdAt);
  if (event.kind === 'delete') {
    return state.deleted ? state : { ...state, deleted: true, deletedByViewerAtMs: atMs };
  }
  if (event.kind === 'undelete') {
    const allowed =
      state.deleted &&
      state.deletedByViewerAtMs !== null &&
      withinUndoWindow(state.deletedByViewerAtMs, atMs);
    return allowed ? { ...state, deleted: false, deletedByViewerAtMs: null } : state;
  }
  if (state.deleted) return state;
  const redrawn = event.shape !== null && event.shape.type === state.shape.type;
  return {
    ...state,
    comment: event.comment ?? state.comment,
    shape: redrawn && event.shape !== null ? event.shape : state.shape,
    editedAt: event.createdAt,
    editedByOwner: false,
  };
};

export const foldState = (
  submission: Submission,
  events: ReadonlyArray<MarkEvent>,
  overrides: ReadonlyArray<OutsideOverride>,
): FoldState => {
  const override = overrides.find((candidate) => candidate.submissionId === submission.id);
  const mine = events.filter(
    (event) =>
      event.target === submission.id &&
      authorKeyOf(event) === authorKeyOf(submission) &&
      (override === undefined || Date.parse(event.createdAt) > Date.parse(override.asOf)),
  );
  return mine.reduce(applyEvent, startOf(submission, override));
};

export const foldMarks = (
  submissions: ReadonlyArray<Submission>,
  events: ReadonlyArray<MarkEvent>,
  overrides: ReadonlyArray<OutsideOverride>,
): Array<ViewedMark> =>
  submissions.flatMap((submission) => {
    const state = foldState(submission, events, overrides);
    return state.deleted
      ? []
      : [
          {
            submission,
            comment: state.comment,
            shape: state.shape,
            editedAt: state.editedAt,
            editedByOwner: state.editedByOwner,
          },
        ];
  });
