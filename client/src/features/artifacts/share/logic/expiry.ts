export type ExpiryChoice = '1d' | '7d' | '30d' | 'date' | 'never';

export const expiryOptions: ReadonlyArray<{
  readonly value: ExpiryChoice;
  readonly label: string;
}> = [
  { value: '1d', label: '1 day' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'date', label: 'On a date…' },
  { value: 'never', label: 'Never' },
];

const DAY_MS = 86_400_000;
const daysOf = { '1d': 1, '7d': 7, '30d': 30 } as const;

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const twoDigits = (value: number): string => String(value).padStart(2, '0');

export const clockTime = (at: Date): string =>
  `${twoDigits(at.getHours())}:${twoDigits(at.getMinutes())}`;

export const stubStamp = (at: Date): string =>
  `${at.getDate()} ${months[at.getMonth()] ?? ''} ${clockTime(at)}`;

export const longStamp = (at: Date): string =>
  `${weekdays[at.getDay()] ?? ''} ${at.getDate()} ${months[at.getMonth()] ?? ''}, ${clockTime(at)}`;

export const dayStamp = (at: Date): string => `${at.getDate()} ${months[at.getMonth()] ?? ''}`;

export const toLocalInput = (iso: string): string => {
  const at = new Date(iso);
  return `${at.getFullYear()}-${twoDigits(at.getMonth() + 1)}-${twoDigits(at.getDate())}T${clockTime(at)}`;
};

export const expiresAtOf = (
  choice: ExpiryChoice,
  dateValue: string,
  now: number,
): string | null | undefined => {
  if (choice === 'never') return null;
  if (choice === 'date') {
    const picked = new Date(dateValue);
    return Number.isNaN(picked.getTime()) ? undefined : picked.toISOString();
  }
  return new Date(now + daysOf[choice] * DAY_MS).toISOString();
};

const INFER_TOLERANCE_MS = 60_000;

export const relativeChoiceOf = (createdAt: string, expiresAt: string): ExpiryChoice | null => {
  const span = Date.parse(expiresAt) - Date.parse(createdAt);
  const match = (['1d', '7d', '30d'] as const).find(
    (choice) => Math.abs(span - daysOf[choice] * DAY_MS) <= INFER_TOLERANCE_MS,
  );
  return match ?? null;
};
