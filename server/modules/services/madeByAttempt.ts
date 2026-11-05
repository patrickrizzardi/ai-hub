import type {
  AdminTarget,
  Reversal,
  ServerGrant,
  ServerSnapshot,
  ServiceDefinition,
} from './definition';

/*
 * What one attempt on a service's server made, so a failure takes back that and nothing else. An
 * attach and an edit that adds databases read the server (definition.ts snapshot) before they
 * provision; when they fail, they read it again and the difference is what the attempt made:
 * databases it created, a user it created, grants it added or revoked. The undo drops and revokes
 * only those (definition.ts revert). A database that was on the server before is never dropped,
 * nor one that extends a name by the scratch rule, however the names compare: an agent's own
 * `analytics` on a per-project Postgres, which an edit then names, survives the edit failing, and
 * so does `analytics_t1` beside it. The second read also says which databases the server lost
 * since the first (a drop that reached them before it failed), so an answer can name them.
 *
 * The record is decided by name, but only over what the attempt asked for: `databases` are the
 * names it would own if it succeeded (an attach: every name; an edit: the ones it adds), so a
 * database the project's agent makes under another name in the meantime, or one of the
 * attachment's own that the edit's provision made again, is never the attempt's to drop.
 */

export interface AttemptScope {
  user: string;
  // the databases the attempt would own alone once it succeeds, the only ones it may take back
  databases: ReadonlyArray<string>;
  // whether a user the attempt created is its to drop (an attach's; an edit's user is the
  // attachment's, whatever the server held)
  dropsUser: boolean;
}

export interface AttemptChange {
  databases: Array<string>;
  userCreated: boolean;
  grantsAdded: Array<ServerGrant>;
  grantsRevoked: Array<ServerGrant>;
}

export interface AttemptOutcome {
  change: AttemptChange;
  // the databases the server held at the first read and does not hold now
  gone: Array<string>;
}

// What an attempt changed between two reads of the server. Pure, so the rule is tested alone.
export const outcomeOf = (
  before: ServerSnapshot,
  after: ServerSnapshot,
  scope: AttemptScope,
): AttemptOutcome => {
  const had = new Set(before.databases);
  const has = new Set(after.databases);
  const granted = new Set(before.grants.map(({ on }) => on));
  const still = new Set(after.grants.map(({ on }) => on));
  return {
    change: {
      databases: [...new Set(scope.databases)].filter((name) => has.has(name) && !had.has(name)),
      userCreated: !before.userExists && after.userExists,
      grantsAdded: after.grants.filter(
        ({ on, name }) => !granted.has(on) && name !== null && scope.databases.includes(name),
      ),
      grantsRevoked: before.grants.filter(({ on }) => !still.has(on)),
    },
    gone: before.databases.filter((name) => !has.has(name)),
  };
};

// The revert that takes a change back: a user the attempt made and may drop goes with its grants.
export const reversalOf = (scope: AttemptScope, change: AttemptChange): Reversal => {
  const dropUser = scope.dropsUser && change.userCreated;
  return {
    user: scope.user,
    databases: change.databases,
    revoke: dropUser ? [] : change.grantsAdded,
    regrant: change.grantsRevoked,
    dropUser,
  };
};

export interface Attempt {
  // reads the server again: what the attempt made and what the server lost since the first read
  compare: () => Promise<AttemptOutcome>;
  // compare, then take back what the attempt made; throws when either fails
  undo: () => Promise<AttemptOutcome>;
}

// Reads the server before the attempt changes anything; throws when it cannot be read.
export const beginAttempt = async (
  definition: ServiceDefinition,
  admin: AdminTarget,
  scope: AttemptScope,
): Promise<Attempt> => {
  const before = await definition.snapshot(admin, scope.user);
  const compare = async (): Promise<AttemptOutcome> =>
    outcomeOf(before, await definition.snapshot(admin, scope.user), scope);
  return {
    compare,
    undo: async () => {
      const outcome = await compare();
      await definition.revert(admin, reversalOf(scope, outcome.change));
      return outcome;
    },
  };
};
