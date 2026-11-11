import type { Bounds, Span } from './range';

/*
 * SQL the Usage page's queries share. Each query binds $1 the user's id, $2 the span's start (null
 * for no start), $3 its end and $4 the account the page counts (null for a user with no account, so
 * nothing matches), and reads the usage table as `u`. A query's own binds start at $5.
 */

// A usage row's tokens: the four counted kinds; thinkingTokens is already inside outputTokens.
export const TOKENS = `(u."inputTokens"::bigint + u."outputTokens" + u."cacheReadTokens"
                         + u."cacheCreationTokens")`;

// The account's usage rows in the span: the (accountId, createdAt) index serves it. The account is
// checked to be the user's before any query runs (accounts.ts usageAccountId) and again here, so
// an account of another user matches no row whatever the caller passed.
export const IN_SPAN = `u."accountId" = (SELECT x."id" FROM "accounts" x
                                          WHERE x."id" = $4::bigint AND x."userId" = $1)
   AND ($2::timestamptz IS NULL OR u."createdAt" >= $2::timestamptz)
   AND u."createdAt" < $3::timestamptz`;

/** The binds IN_SPAN reads: the range's own span, or `span` (the comparison, a chart's stretch). */
export const spanBinds = (
  userId: number,
  bounds: Bounds,
  span: Bounds | Span = bounds,
): [number, string | null, string, number | null] => [
  userId,
  span.from === null ? null : span.from.toISOString(),
  span.to.toISOString(),
  bounds.accountId,
];

// Counts and sums of bigint come back from Postgres as text.
export const count = (value: string | number | null): number =>
  value === null ? 0 : Number(value);
