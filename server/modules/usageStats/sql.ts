import type { Bounds, Span } from './range';

/*
 * SQL the Usage page's queries share. Each query binds $1 the user's id, $2 the span's start (null
 * for no start) and $3 its end, and reads the usage table as `u`.
 */

// A usage row's tokens: the four counted kinds; thinkingTokens is already inside outputTokens.
export const TOKENS = `(u."inputTokens"::bigint + u."outputTokens" + u."cacheReadTokens"
                         + u."cacheCreationTokens")`;

// The user's usage rows in the span, through the user's accounts: the (accountId, createdAt)
// index serves it.
export const IN_SPAN = `u."accountId" IN (SELECT "id" FROM "accounts" WHERE "userId" = $1)
   AND ($2::timestamptz IS NULL OR u."createdAt" >= $2::timestamptz)
   AND u."createdAt" < $3::timestamptz`;

// The binds IN_SPAN reads, for the range or for one span.
export const spanBinds = (userId: number, span: Bounds | Span): [number, string | null, string] => [
  userId,
  span.from === null ? null : span.from.toISOString(),
  span.to.toISOString(),
];

// Counts and sums of bigint come back from Postgres as text.
export const count = (value: string | number | null): number =>
  value === null ? 0 : Number(value);
