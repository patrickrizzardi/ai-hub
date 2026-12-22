export type Badge = number | null;

export const badgeText = (badge: Badge): string => (badge === null ? '…' : String(badge));

export const badgeWord = (badge: Badge): string =>
  badge === null ? 'not yet numbered' : String(badge);

export const nextNumber = (badges: ReadonlyArray<Badge>): number =>
  Math.max(0, ...badges.map((badge) => badge ?? 0)) + 1;
