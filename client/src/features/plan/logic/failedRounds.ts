import type { TaskView } from '@shared/validation/Board';

export const failedRoundsText = (
  card: Pick<TaskView, 'failedVerifications' | 'verifyFailLimit'>,
): string =>
  card.verifyFailLimit === null
    ? String(card.failedVerifications)
    : `${card.failedVerifications} of ${card.verifyFailLimit}`;

export const failedRoundsShort = (
  card: Pick<TaskView, 'failedVerifications' | 'verifyFailLimit'>,
): string =>
  card.verifyFailLimit === null
    ? String(card.failedVerifications)
    : `${card.failedVerifications}/${card.verifyFailLimit}`;
