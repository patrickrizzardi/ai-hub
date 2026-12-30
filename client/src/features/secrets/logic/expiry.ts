import { plural } from '@/lib/words';
/** How many days ahead an expiry is flagged on the Secrets page. */
export const EXPIRY_WARN_DAYS = 30;

/**
 * Where a secret's expiry stands. `expiresInDays` is the hub's count of whole days left, rounded
 * up, so 0 or less (or status 'expired') means the date has passed; null means no expiry.
 *  - none     no expiry is set
 *  - later    more than 30 days away
 *  - soon     within 30 days: flagged, with the days left
 *  - expired  the date has passed
 */
export type ExpiryFlag =
  | { readonly state: 'none' }
  | { readonly state: 'later' }
  | { readonly state: 'soon'; readonly days: number }
  | { readonly state: 'expired' };

export const expiryFlag = (secret: {
  readonly status: 'saved' | 'expired';
  readonly expiresInDays: number | null;
}): ExpiryFlag => {
  if (secret.status === 'expired') {
    return { state: 'expired' };
  }
  const days = secret.expiresInDays;
  if (days === null) {
    return { state: 'none' };
  }
  if (days <= 0) {
    return { state: 'expired' };
  }
  return days <= EXPIRY_WARN_DAYS ? { state: 'soon', days } : { state: 'later' };
};

/** Whether the Secrets page counts it as expiring: due within 30 days, or already past. */
export const needsReplacing = (flag: ExpiryFlag): boolean =>
  flag.state === 'soon' || flag.state === 'expired';

/**
 * "Expires in 12 days", "Expires in 1 day", "Expired"; `short` drops the verb for a table cell
 * ("In 12 days"). Null when nothing is flagged.
 */
export const expiryText = (flag: ExpiryFlag, short = false): string | null => {
  if (flag.state === 'expired') {
    return 'Expired';
  }
  if (flag.state === 'soon') {
    return `${short ? 'In' : 'Expires in'} ${plural(flag.days, 'day')}`;
  }
  return null;
};
