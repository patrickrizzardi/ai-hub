import { expect, test } from 'bun:test';

import type { UsageScope } from './queries';
import { usageKeys, usageQuery } from './queries';

const scope: UsageScope = { accountId: 1, range: 'week', tz: 'Europe/London', ready: true };

test.each<[string, UsageScope, 'agent' | 'model']>([
  ['the view', scope, 'model'],
  ['the account', { ...scope, accountId: 2 }, 'agent'],
  ['no account', { ...scope, accountId: null }, 'agent'],
  ['the range', { ...scope, range: 'last' }, 'agent'],
  ['the zone', { ...scope, tz: 'America/New_York' }, 'agent'],
])(
  "High: Efficiency reads again when %s changes (bug: Efficiency's cache key leaves out the account, range, zone or view, so switching one shows the figures read for another until a reload)",
  (_what, other, view) => {
    expect(usageKeys.efficiency(view, other)).not.toEqual(usageKeys.efficiency('agent', scope));
  },
);

test.each<[string, UsageScope]>([
  ['the account', { ...scope, accountId: 2 }],
  ['no account', { ...scope, accountId: null }],
  ['the range', { ...scope, range: 'last' }],
  ['the zone', { ...scope, tz: 'America/New_York' }],
])(
  'High: Reliability and Waiting read again when %s changes (bug: the Reliability or Waiting key leaves out the account, range or zone, so switching one shows the figures read for another until a reload)',
  (_what, other) => {
    expect(usageKeys.reliability(other)).not.toEqual(usageKeys.reliability(scope));
    expect(usageKeys.waiting(other)).not.toEqual(usageKeys.waiting(scope));
  },
);

test('Efficiency asks for its view with the range, the zone and the account', () => {
  expect(usageQuery(scope, { view: 'model' })).toBe(
    'view=model&range=week&tz=Europe%2FLondon&accountId=1',
  );
});
