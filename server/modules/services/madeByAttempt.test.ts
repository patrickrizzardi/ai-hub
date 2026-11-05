import { describe, expect, test } from 'bun:test';
import type { Reversal, ServerSnapshot } from './definition';
import { outcomeOf, reversalOf } from './madeByAttempt';
import type { AttemptScope } from './madeByAttempt';

/*
 * What a failed attach or edit takes back (madeByAttempt.ts outcomeOf and reversalOf), from two
 * reads of the server. High tier (data loss and grants on a shared server): the undo drops and
 * revokes exactly this. The real snapshot SQL is read against the real Postgres in
 * services-provision.test.ts, and the flows that use it in services-attachments.test.ts and
 * services-attachment-databases.test.ts.
 */

const snap = (
  databases: Array<string>,
  userExists: boolean,
  grants: Array<string> = [],
): ServerSnapshot => ({
  databases,
  userExists,
  grants: grants.map((on) => ({ on, name: on.replace(/\\_%$/, '').replaceAll('\\_', '_') })),
});

const reversal = (
  before: ServerSnapshot,
  after: ServerSnapshot,
  scope: Omit<AttemptScope, 'user'>,
): Omit<Reversal, 'user'> & { gone: Array<string> } => {
  const at = { user: 'hub_p1', ...scope };
  const { change, gone } = outcomeOf(before, after, at);
  const { user: _user, ...rest } = reversalOf(at, change);
  return {
    ...rest,
    revoke: rest.revoke.map(({ on }) => ({ on, name: null })),
    regrant: rest.regrant.map(({ on }) => ({ on, name: null })),
    gone,
  };
};

const on = (...grants: Array<string>): Array<{ on: string; name: null }> =>
  grants.map((grant) => ({ on: grant, name: null }));

describe('what a failed attempt takes back', () => {
  /*
   * Bug caught, one per row: an edit naming the agent's existing `analytics` dropping it (and the
   * scratch database beside it) when it fails; a database the attempt made left behind; one the
   * project's agent made meanwhile under another name taken for the attempt's; a user an attach made
   * left behind, or dropped by an edit, whose attachment owns it; an orphan's user (there before the
   * attach) dropped with its data's grant; an own name's grant the edit's provision put back revoked;
   * the grants an attach's startOver revoked not given back, stranding the orphan's data; and a drop
   * that took databases before it failed not reported as such.
   */
  test.each<
    [
      string,
      ServerSnapshot,
      ServerSnapshot,
      Omit<AttemptScope, 'user'>,
      ReturnType<typeof reversal>,
    ]
  >([
    [
      'keeps a database that was there before, with its scratch database',
      snap(['app', 'analytics', 'analytics_t1'], true),
      snap(['app', 'analytics', 'analytics_t1', 'fresh'], true),
      { databases: ['analytics', 'fresh'], dropsUser: false },
      { databases: ['fresh'], revoke: [], regrant: [], dropUser: false, gone: [] },
    ],
    [
      'leaves a database the agent made under another name',
      snap(['app'], true),
      snap(['app', 'app_t9', 'fresh'], true),
      { databases: ['fresh'], dropsUser: false },
      { databases: ['fresh'], revoke: [], regrant: [], dropUser: false, gone: [] },
    ],
    [
      "drops an attach's new user with its grants",
      snap(['mysql'], false),
      snap(['mysql', 'shop'], true, ['shop', 'shop\\_%']),
      { databases: ['shop'], dropsUser: true },
      { databases: ['shop'], revoke: [], regrant: [], dropUser: true, gone: [] },
    ],
    [
      "keeps an edit's user and revokes only the grants it added",
      snap(['mysql'], false),
      snap(['mysql', 'shop', 'more'], true, ['shop', 'shop\\_%', 'more', 'more\\_%']),
      { databases: ['more'], dropsUser: false },
      {
        databases: ['more'],
        revoke: on('more', 'more\\_%'),
        regrant: [],
        dropUser: false,
        gone: [],
      },
    ],
    [
      "keeps an orphan's user and the grant on its data",
      snap(['shop', 'shop_t1'], true, ['shop', 'shop\\_%']),
      snap(['shop', 'shop_t1', 'store'], true, ['shop', 'shop\\_%', 'store', 'store\\_%']),
      { databases: ['shop', 'store'], dropsUser: true },
      {
        databases: ['store'],
        revoke: on('store', 'store\\_%'),
        regrant: [],
        dropUser: false,
        gone: [],
      },
    ],
    [
      'gives back the grants an attach revoked',
      snap(['shop_test_x'], true, ['shop\\_test\\_x', 'shop\\_test\\_x\\_%']),
      snap(['shop_test_x', 'shop_test'], true, ['shop\\_test', 'shop\\_test\\_%']),
      { databases: ['shop_test'], dropsUser: true },
      {
        databases: ['shop_test'],
        revoke: on('shop\\_test', 'shop\\_test\\_%'),
        regrant: on('shop\\_test\\_x', 'shop\\_test\\_x\\_%'),
        dropUser: false,
        gone: [],
      },
    ],
    [
      'names what a drop took before it failed',
      snap(['app', 'old', 'old_t1', 'old_s0123456789ab'], true),
      snap(['app', 'old'], true),
      { databases: [], dropsUser: false },
      {
        databases: [],
        revoke: [],
        regrant: [],
        dropUser: false,
        gone: ['old_t1', 'old_s0123456789ab'],
      },
    ],
  ])('%s', (_case, before, after, scope, expected) => {
    expect(reversal(before, after, scope)).toEqual(expected);
  });
});
