import type { ArtifactShare } from '../api';

export type EdgeTone = 'acc' | 'warn' | 'crit';

const isBehindOnMarks = (share: ArtifactShare): boolean =>
  share.status === 'active' &&
  share.marks !== 'hidden' &&
  share.link !== null &&
  (share.link.predatesMarks ||
    share.link.missingMarks.length > 0 ||
    share.link.changedMarks.length > 0);

export const publishFailed = (share: ArtifactShare): boolean =>
  share.status === 'active' && share.marks !== 'hidden' && share.lastPublishError !== null;

const needsPublish = (share: ArtifactShare): boolean =>
  isBehindOnMarks(share) || publishFailed(share);

export const sharesToPublish = (
  shares: ReadonlyArray<ArtifactShare> | undefined,
): Array<ArtifactShare> => (shares ?? []).filter(needsPublish);

export const edgeToneOf = (behind: ReadonlyArray<ArtifactShare>): EdgeTone => {
  if (behind.some(publishFailed)) return 'crit';
  return behind.some((share) => share.access === 'public') ? 'warn' : 'acc';
};

export const leadShareOf = (behind: ReadonlyArray<ArtifactShare>): ArtifactShare | null =>
  behind.find(publishFailed) ??
  behind.find((share) => share.access === 'public') ??
  behind[0] ??
  null;

const SAME_DAY_MS = 86_400_000;

const twoDigits = (value: number): string => String(value).padStart(2, '0');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const whenOf = (iso: string, now: Date): string => {
  const at = new Date(iso);
  const clock = `${twoDigits(at.getHours())}:${twoDigits(at.getMinutes())}`;
  const sameDay =
    at.toDateString() === now.toDateString() && now.getTime() - at.getTime() < SAME_DAY_MS;
  return sameDay ? clock : `${at.getDate()} ${MONTHS[at.getMonth()] ?? ''} ${clock}`;
};

export const whenOrNull = (iso: string | null | undefined, now: Date): string | null =>
  iso === null || iso === undefined ? null : whenOf(iso, now);
