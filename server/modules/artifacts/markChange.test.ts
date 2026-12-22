import { describe, expect, test } from 'bun:test';
import { isShownToOwner, markChange, sameJson, withinUndoWindow } from './markChange';
import type { MarkStateFields } from './markChange';
import type { MarkShape } from '../../../shared/validation/Artifact';

/*
 * What the next send carries for one mark (markChange.ts). High tier: a state machine that decides
 * what an agent is told. Bug caught: a never-sent mark that was deleted still sent as DELETED, an
 * edit back to the sent text still sent as CHANGED, a deletion sent twice, a mark shown after its
 * deletion was sent.
 */

const SENT_AT = new Date('2026-12-22T10:00:00Z');
const PIN: MarkShape = { type: 'pin', points: [{ x: 1, y: 2 }] };

const markOf = (fields: Partial<MarkStateFields>): MarkStateFields => ({
  comment: 'Bigger',
  shape: PIN,
  sentAt: SENT_AT,
  sentComment: 'Bigger',
  sentShape: PIN,
  deletedAt: null,
  deletionSentAt: null,
  ...fields,
});

describe('High: markChange', () => {
  test('a mark never sent is new, and stays out of the send once deleted', () => {
    expect(markChange(markOf({ sentAt: null, sentComment: null, sentShape: null }))).toBe('new');
    expect(
      markChange(markOf({ sentAt: null, sentComment: null, sentShape: null, deletedAt: SENT_AT })),
    ).toBeNull();
  });

  test('a sent mark is changed only when its text or shape differs from what was sent', () => {
    expect(markChange(markOf({}))).toBeNull();
    expect(markChange(markOf({ comment: '  Bigger ' }))).toBeNull();
    expect(markChange(markOf({ comment: 'Smaller' }))).toBe('changed');
    expect(markChange(markOf({ shape: { type: 'pin', points: [{ x: 9, y: 2 }] } }))).toBe(
      'changed',
    );
  });

  test('a sent mark deleted is deleted until the deletion is sent, then gone', () => {
    expect(markChange(markOf({ deletedAt: SENT_AT }))).toBe('deleted');
    expect(markChange(markOf({ deletedAt: SENT_AT, deletionSentAt: SENT_AT }))).toBeNull();
  });

  test('the owner still sees a deleted mark only while its deletion is unsent', () => {
    expect(isShownToOwner(markOf({}))).toBe(true);
    expect(isShownToOwner(markOf({ deletedAt: SENT_AT }))).toBe(true);
    expect(isShownToOwner(markOf({ deletedAt: SENT_AT, deletionSentAt: SENT_AT }))).toBe(false);
    expect(isShownToOwner(markOf({ sentAt: null, sentComment: null, deletedAt: SENT_AT }))).toBe(
      false,
    );
  });

  test('undo lasts 10 s plus a 2 s grace', () => {
    expect(withinUndoWindow(SENT_AT, new Date(SENT_AT.getTime() + 12_000))).toBe(true);
    expect(withinUndoWindow(SENT_AT, new Date(SENT_AT.getTime() + 12_001))).toBe(false);
  });

  test('sameJson ignores key order and tells arrays from objects', () => {
    expect(sameJson({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(sameJson([1], { 0: 1 })).toBe(false);
    expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });
});
