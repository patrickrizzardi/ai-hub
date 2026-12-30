import { plural } from '@/lib/plural';

import type { SessionBulkRetireResult } from '../api/types';
import type { SessionRow } from './sessionList';

export const canRetire = ({ session }: SessionRow): boolean =>
  !session.retired && session.agentsRunning === 0;

export const blockedReasonOf = ({ session }: SessionRow): string | null =>
  session.retired || session.agentsRunning === 0
    ? null
    : `Can’t retire while ${plural(session.agentsRunning, 'agent')} under it ${
        session.agentsRunning === 1 ? 'runs' : 'run'
      }`;

export interface BulkSelection {
  readonly eligibleShown: ReadonlyArray<SessionRow>;
  readonly tickedIds: ReadonlyArray<string>;
  readonly notShown: number;
  readonly blockedShown: number;
  readonly allShownTicked: boolean;
}

export const selectionOf = (
  rows: ReadonlyArray<SessionRow>,
  shown: ReadonlyArray<SessionRow>,
  ticked: ReadonlySet<string>,
): BulkSelection => {
  const eligibleShown = shown.filter(canRetire);
  const tickedIds = rows
    .filter((row) => ticked.has(row.session.id) && canRetire(row))
    .map((row) => row.session.id);
  const shownTicked = eligibleShown.filter((row) => ticked.has(row.session.id)).length;
  return {
    eligibleShown,
    tickedIds,
    notShown: tickedIds.length - shownTicked,
    blockedShown: shown.filter((row) => blockedReasonOf(row) !== null).length,
    allShownTicked: eligibleShown.length > 0 && shownTicked === eligibleShown.length,
  };
};

interface RefusedSession {
  readonly sessionId: string;
  readonly reason: string;
}

export type BulkNotice =
  | { readonly kind: 'retired'; readonly count: number; readonly undoIds: ReadonlyArray<string> }
  | {
      readonly kind: 'partial';
      readonly count: number;
      readonly refused: ReadonlyArray<RefusedSession>;
      readonly undoIds: ReadonlyArray<string>;
    }
  | { readonly kind: 'notRetired'; readonly count: number; readonly message: string | null }
  | { readonly kind: 'broughtBack'; readonly count: number }
  | {
      readonly kind: 'undoFailed';
      readonly count: number;
      readonly undoIds: ReadonlyArray<string>;
      readonly message: string | null;
    };

export const undoIdsOf = (
  sentIds: ReadonlyArray<string>,
  changed: SessionBulkRetireResult['changed'],
): Array<string> => {
  const sent = new Set(sentIds);
  return changed
    .filter((row) => sent.has(row.id) || (row.observes !== null && sent.has(row.observes)))
    .map((row) => row.id);
};

export const noticeAfterRetire = (
  sentIds: ReadonlyArray<string>,
  result: SessionBulkRetireResult,
): BulkNotice => {
  const changedIds = new Set(result.changed.map((row) => row.id));
  const count = sentIds.filter((id) => changedIds.has(id)).length;
  const undoIds = undoIdsOf(sentIds, result.changed);
  return result.refused.length === 0
    ? { kind: 'retired', count, undoIds }
    : { kind: 'partial', count, refused: result.refused, undoIds };
};
