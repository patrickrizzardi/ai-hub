export const GUEST_NAME_MAX = 40;
export const GUEST_ID_HEADER = 'x-guest-id';
const GUEST_ID_PATTERN = /^[A-Za-z0-9_-]{22,64}$/u;
const FORBIDDEN_NAME_CHARACTERS = /\p{C}/u;

export interface Identity {
  email: string | null;
  guestId: string | null;
  guestName: string | null;
}

export type NameResult = { ok: true; name: string } | { ok: false; reason: string };

export const isGuestId = (value: unknown): value is string =>
  typeof value === 'string' && GUEST_ID_PATTERN.test(value);

export const authorKeyOf = ({ email, guestId }: Pick<Identity, 'email' | 'guestId'>): string =>
  email ?? `guest:${guestId ?? ''}`;

export const parseGuestName = (value: unknown): NameResult => {
  if (typeof value !== 'string') return { ok: false, reason: 'guestName must be text' };
  const name = value.trim().replaceAll(/\s+/gu, ' ');
  if (name === '') return { ok: false, reason: 'guestName is needed: type a name' };
  if (FORBIDDEN_NAME_CHARACTERS.test(name)) {
    return { ok: false, reason: 'guestName has a character that is not text' };
  }
  if ([...name].length > GUEST_NAME_MAX) {
    return { ok: false, reason: `guestName has at most ${GUEST_NAME_MAX} characters` };
  }
  return { ok: true, name };
};

const hasOneAuthor = ({ email, guestId }: Pick<Identity, 'email' | 'guestId'>): boolean =>
  email === null ? isGuestId(guestId) : email !== '' && guestId === null;

const hasOneIdentity = (identity: Identity): boolean => {
  if (!hasOneAuthor(identity)) return false;
  const { email, guestName } = identity;
  return email === null ? guestName !== null && parseGuestName(guestName).ok : guestName === null;
};

export const displayNameOf = ({ email, guestName }: Identity): string =>
  guestName ?? (email ?? '').split('@')[0] ?? '';

export const shortAddressOf = (email: string): string => {
  const at = email.lastIndexOf('@');
  const [firstLetter = ''] = email.slice(0, at);
  return `${firstLetter}…${email.slice(at)}`;
};

const textOrNull = (value: unknown): string | null | undefined => {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' ? value : undefined;
};

export const identityOfFile = (
  file: Record<string, unknown>,
  carriesName: boolean,
): Identity | null => {
  const email = textOrNull(file['email']);
  const guestId = textOrNull(file['guestId']);
  const guestName = carriesName ? textOrNull(file['guestName']) : null;
  if (email === undefined || guestId === undefined || guestName === undefined) return null;
  const identity = { email, guestId, guestName };
  return (carriesName ? hasOneIdentity(identity) : hasOneAuthor(identity)) ? identity : null;
};
