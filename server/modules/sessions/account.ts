import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Account from '../../database/models/Account';
import type { AccountSource } from '../../../shared/validation/Session';
import { LibraryError } from '../library/errors';
import { SecretOpenError } from '../secrets/crypto';
import { readSecret } from '../secrets/store';

/*
 * Which of the user's Claude accounts a session runs on. Worked out afresh at the start of every
 * turn (claude/execute.ts), and for a new session as it is created (dispatch.ts), by one rule:
 *
 *  1. the session's own pin (sessions.pinnedAccountId, PATCH /sessions/:id/account);
 *  2. else the pin of the nearest session above it, up the parent links: whatever dispatched it,
 *     consulted it or was handed it, so a pin carries down the whole tree, a child's own pin beating
 *     its ancestors', and the tree beating any project, a consult into another project included;
 *  3. else the account assigned to the session's project;
 *  4. else the user's default account;
 *  5. else the user's oldest (a user has a default whenever they have an account, so this is for
 *     rows the code that keeps it never wrote).
 * A new session has no pin of its own, so it starts at its parent's (2). A turn already running
 * keeps the account it started on: nothing here touches a running turn.
 *
 * One recursive query answers it for any number of sessions (RESOLVE_SQL), so a list of sessions
 * costs one query, not one per row. Every key it follows carries userId, so a walk never leaves the
 * user's own sessions, and a session id of another user resolves as one that does not exist. The
 * walk stops at the first pin, and at MAX_DEPTH, so a parent loop written into the table by hand
 * cannot run forever.
 *
 * An account with no token yet (secrets/accounts.ts), or whose token will not open with the hub's
 * key, is refused with what to do about it, rather than falling back to another account: the owner
 * picked this one. The token itself is read from
 * the secrets store (secrets/store.ts readSecret), which stamps its lastUsedAt.
 */

const MAX_DEPTH = 256;

// One row per subject: `key` names it in the answer, `walkFrom` is the session the pin walk starts
// at (null: no walk), `projectId` the project whose account comes third, `own` whether a pin found
// at walkFrom itself is the subject's own (pinned) or an ancestor's (inherited).
const resolveSql = (subjects: string): string => `
WITH RECURSIVE "subjects" AS (${subjects}),
"walk" AS (
  SELECT "k"."key", "s"."parentSessionId", "s"."pinnedAccountId", 0 AS "depth"
    FROM "subjects" AS "k"
    JOIN "sessions" AS "s" ON "s"."id" = "k"."walkFrom" AND "s"."userId" = $1
  UNION ALL
  SELECT "w"."key", "p"."parentSessionId", "p"."pinnedAccountId", "w"."depth" + 1
    FROM "walk" AS "w"
    JOIN "sessions" AS "p" ON "p"."id" = "w"."parentSessionId" AND "p"."userId" = $1
   WHERE "w"."pinnedAccountId" IS NULL AND "w"."depth" < ${MAX_DEPTH}
),
"pins" AS (
  SELECT DISTINCT ON ("key") "key", "pinnedAccountId", "depth"
    FROM "walk" WHERE "pinnedAccountId" IS NOT NULL
   ORDER BY "key", "depth"
),
"fallback" AS (
  SELECT "id" FROM "accounts" WHERE "userId" = $1 ORDER BY "isDefault" DESC, "id" ASC LIMIT 1
)
SELECT "k"."key", "k"."projectId", "a"."id" AS "accountId", "a"."name" AS "accountName",
  "a"."secretId",
  CASE
    WHEN "pins"."key" IS NOT NULL
      THEN CASE WHEN "k"."own" AND "pins"."depth" = 0 THEN 'pinned' ELSE 'inherited' END
    WHEN "pr"."accountId" IS NOT NULL THEN 'project'
    ELSE 'default'
  END AS "source"
FROM "subjects" AS "k"
LEFT JOIN "pins" ON "pins"."key" = "k"."key"
LEFT JOIN "projects" AS "pr" ON "pr"."id" = "k"."projectId" AND "pr"."userId" = $1
LEFT JOIN "accounts" AS "a" ON "a"."userId" = $1
  AND "a"."id" = COALESCE("pins"."pinnedAccountId", "pr"."accountId", (SELECT "id" FROM "fallback"))`;

// Every subject is a session of the user, walking from itself.
const SESSIONS_SQL = resolveSql(
  `SELECT "id"::text AS "key", "id" AS "walkFrom", "projectId", true AS "own"
     FROM "sessions" WHERE "userId" = $1 AND "id" = ANY($2::uuid[])`,
);

const ALL_SESSIONS_SQL = resolveSql(
  `SELECT "id"::text AS "key", "id" AS "walkFrom", "projectId", true AS "own"
     FROM "sessions" WHERE "userId" = $1`,
);

// One subject: a session about to be created under this parent (or none) in this project (or none).
const NEW_SESSION_SQL = resolveSql(
  `SELECT 'new'::text AS "key", $2::uuid AS "walkFrom", $3::bigint AS "projectId", false AS "own"`,
);

interface Row {
  key: string;
  projectId: number | null;
  accountId: number | null;
  accountName: string | null;
  secretId: number | null;
  source: AccountSource;
}

// The account a session runs on and why; accountId and accountName are null only when the user
// has no account at all.
export interface EffectiveAccount {
  accountId: number | null;
  accountName: string | null;
  source: AccountSource;
}

const effectiveOf = ({ accountId, accountName, source }: Row): EffectiveAccount => ({
  accountId,
  accountName,
  source,
});

// The account each of the user's sessions among `ids` would run its next turn on, by session id,
// in one query. An id that is not the user's session is left out.
export const effectiveAccounts = async (
  userId: number,
  ids: ReadonlyArray<string>,
): Promise<Map<string, EffectiveAccount>> => {
  if (ids.length === 0) return new Map();
  const rows = await sequelize.query<Row>(SESSIONS_SQL, {
    bind: [userId, [...new Set(ids)]],
    type: QueryTypes.SELECT,
  });
  return new Map(rows.map((row) => [row.key, effectiveOf(row)]));
};

export interface SessionAccount extends EffectiveAccount {
  sessionId: string;
  projectId: number | null;
}

// The same for every session the user has, with its project: what an account change reads to know
// which sessions it moved (sessionAccount.ts).
export const allEffectiveAccounts = async (userId: number): Promise<Array<SessionAccount>> => {
  const rows = await sequelize.query<Row>(ALL_SESSIONS_SQL, {
    bind: [userId],
    type: QueryTypes.SELECT,
  });
  return rows.map((row) => ({ ...effectiveOf(row), sessionId: row.key, projectId: row.projectId }));
};

// The account must exist and have a token; the message says what to do when it does not.
const usable = (row: Row | undefined): { accountId: number; secretId: number } => {
  if (row === undefined || row.accountId === null) {
    throw new LibraryError(
      'You have no Claude account set up. Add one in Settings › Secrets.',
      'notFound',
    );
  }
  if (row.secretId === null) {
    throw new LibraryError(
      `The Claude account "${row.accountName ?? ''}" has no token yet. Add its token in Settings › Secrets.`,
      'conflict',
    );
  }
  return { accountId: row.accountId, secretId: row.secretId };
};

/*
 * The account a new session starts on: its parent's pin or the nearest one above (a dispatched,
 * consulted or handed-over child's parent is the session that made it), else its project's account,
 * else the default. The project must already be known to be the user's (projects/launch.ts).
 */
export const accountForNewSession = async (
  userId: number,
  { parentSessionId, projectId }: { parentSessionId: string | null; projectId: number | null },
): Promise<number> => {
  const [row] = await sequelize.query<Row>(NEW_SESSION_SQL, {
    bind: [userId, parentSessionId, projectId],
    type: QueryTypes.SELECT,
  });
  return usable(row).accountId;
};

export interface TurnAccount {
  accountId: number;
  token: string;
}

/*
 * The account a turn of this session runs on, with its token read from the store. A session that
 * does not exist yet, or is not the user's, resolves as one with no pin and no project: the
 * caller's claim on the id decides whether it may run (claude/execute.ts).
 */
export const accountForTurn = async (userId: number, sessionId: string): Promise<TurnAccount> => {
  const [row] = await sequelize.query<Row>(SESSIONS_SQL, {
    bind: [userId, [sessionId]],
    type: QueryTypes.SELECT,
  });
  const resolved =
    row ??
    (
      await sequelize.query<Row>(NEW_SESSION_SQL, {
        bind: [userId, null, null],
        type: QueryTypes.SELECT,
      })
    )[0];
  const { accountId, secretId } = usable(resolved);
  try {
    return { accountId, token: await readSecret(userId, secretId) };
  } catch (error) {
    if (!(error instanceof SecretOpenError)) throw error;
    console.error(`The token of account ${accountId} would not open for a turn`, error);
    throw new LibraryError(
      `The token of the Claude account "${resolved?.accountName ?? ''}" can't be read with the hub's key. Enter it again in Settings › Secrets.`,
      'conflict',
    );
  }
};

/*
 * The token of the user's default account (else the oldest): for the hub's own calls on the user's
 * behalf that belong to no session, such as counting the tokens of a library item
 * (claude/tokenMeter.ts).
 */
export const defaultAccountToken = async (userId: number): Promise<string> => {
  const account = await Account.findOne({
    where: { userId },
    order: [
      ['isDefault', 'DESC'],
      ['id', 'ASC'],
    ],
  });
  const { secretId } = usable(
    account === null
      ? undefined
      : {
          key: 'default',
          projectId: null,
          accountId: account.id,
          accountName: account.name,
          secretId: account.secretId,
          source: 'default',
        },
  );
  return readSecret(userId, secretId);
};
