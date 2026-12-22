import type { AccessVerifier } from './access';
import { GUEST_ID_HEADER, isGuestId, parseGuestName } from './author';
import type { Identity } from './author';

const ACCESS_COOKIE = 'CF_Authorization';
const IP_HEADER = 'cf-connecting-ip';
const IP_MAX_LENGTH = 45;
const UNKNOWN_IP = 'unknown';

export type Visitor =
  | { kind: 'verified'; email: string }
  | { kind: 'guest'; guestId: string | null; guestIdMalformed: boolean }
  | { kind: 'unverifiable' };

export type AuthorResult =
  { ok: true; identity: Identity } | { ok: false; status: 400 | 503; reason: string };

const cookieValue = (request: Request, name: string): string | null => {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator !== -1 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
};

export const guestVisitor = (request: Request): Visitor => {
  const header = request.headers.get(GUEST_ID_HEADER);
  return {
    kind: 'guest',
    guestId: isGuestId(header) ? header : null,
    guestIdMalformed: header !== null && !isGuestId(header),
  };
};

export const publicVisitor = async (
  request: Request,
  verifier: AccessVerifier | null,
): Promise<Visitor> => {
  const token = cookieValue(request, ACCESS_COOKIE);
  if (token === null || token === '' || verifier === null) return guestVisitor(request);
  const verdict = await verifier.verify(token);
  if (verdict.ok) return { kind: 'verified', email: verdict.email };
  return verdict.reason === 'unavailable' ? { kind: 'unverifiable' } : guestVisitor(request);
};

export type WhoResult =
  | { ok: true; who: Pick<Identity, 'email' | 'guestId'> }
  | { ok: false; status: 400 | 503; reason: string };

export const whoOf = (visitor: Visitor): WhoResult => {
  if (visitor.kind === 'verified') {
    return { ok: true, who: { email: visitor.email, guestId: null } };
  }
  if (visitor.kind === 'unverifiable') {
    return { ok: false, status: 503, reason: 'Your sign-in could not be checked; try again' };
  }
  if (visitor.guestId === null) {
    return {
      ok: false,
      status: 400,
      reason: visitor.guestIdMalformed
        ? 'The X-Guest-Id header must be 22 to 64 letters, digits, - or _'
        : 'Send your guest id in the X-Guest-Id header',
    };
  }
  return { ok: true, who: { email: null, guestId: visitor.guestId } };
};

export const authorOfWrite = (visitor: Visitor, submittedName: string | null): AuthorResult => {
  const found = whoOf(visitor);
  if (!found.ok) return found;
  if (found.who.email !== null) {
    return { ok: true, identity: { ...found.who, guestName: null } };
  }
  const name = parseGuestName(submittedName ?? '');
  return name.ok
    ? { ok: true, identity: { ...found.who, guestName: name.name } }
    : { ok: false, status: 400, reason: name.reason };
};

export const ipOf = (request: Request): string => {
  const header = request.headers.get(IP_HEADER)?.trim() ?? '';
  return header === '' || header.length > IP_MAX_LENGTH ? UNKNOWN_IP : header;
};
