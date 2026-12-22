import type { MarkChange, MarkShape } from '../../../shared/validation/Artifact';

import { withinUndoWindow as withinUndoWindowMs } from '../../../hub-share/markFold';

export interface MarkStateFields {
  comment: string;
  shape: MarkShape;
  sentAt: Date | null;
  sentComment: string | null;
  sentShape: MarkShape | null;
  deletedAt: Date | null;
  deletionSentAt: Date | null;
}

export const sameJson = (first: unknown, second: unknown): boolean => {
  if (first === second) return true;
  if (
    typeof first !== 'object' ||
    typeof second !== 'object' ||
    first === null ||
    second === null
  ) {
    return false;
  }
  if (Array.isArray(first) !== Array.isArray(second)) return false;
  const firstEntries = Object.entries(first);
  if (firstEntries.length !== Object.keys(second).length) return false;
  return firstEntries.every(([key, value]) =>
    sameJson(value, (second as Record<string, unknown>)[key]),
  );
};

export const markChange = (mark: MarkStateFields): MarkChange | null => {
  if (mark.deletedAt !== null) {
    return mark.sentAt !== null && mark.deletionSentAt === null ? 'deleted' : null;
  }
  if (mark.sentAt === null) return 'new';
  const unchanged =
    mark.comment.trim() === (mark.sentComment ?? '').trim() && sameJson(mark.shape, mark.sentShape);
  return unchanged ? null : 'changed';
};

export const isShownToOwner = (mark: MarkStateFields): boolean =>
  mark.deletedAt === null || markChange(mark) === 'deleted';

export const withinUndoWindow = (deletedAt: Date, undoAt: Date): boolean =>
  withinUndoWindowMs(deletedAt.getTime(), undoAt.getTime());
