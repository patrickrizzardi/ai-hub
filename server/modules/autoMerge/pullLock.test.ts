import { expect, test } from 'bun:test';
import { withPullLock } from './pullLock';

const holdFor = async (milliseconds: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
};

test('High: two runs on one pull request overlapping, so both merge or both comment; a failed run blocking the next; another pull request waiting', async () => {
  const events: Array<string> = [];
  const run = async (project: number, pull: number, name: string, fail = false): Promise<void> => {
    await withPullLock(project, pull, async () => {
      events.push(`${name} start`);
      await holdFor(20);
      events.push(`${name} end`);
      if (fail) throw new Error(`${name} failed`);
    });
  };
  const results = await Promise.allSettled([
    run(1, 7, 'first', true),
    run(1, 7, 'second'),
    run(1, 8, 'other pull request'),
    run(2, 7, 'other project'),
  ]);
  expect(results.map(({ status }) => status)).toEqual([
    'rejected',
    'fulfilled',
    'fulfilled',
    'fulfilled',
  ]);
  const order = (name: string): number => events.indexOf(name);
  expect(order('first end')).toBeLessThan(order('second start'));
  expect(order('other pull request start')).toBeLessThan(order('first end'));
  expect(order('other project start')).toBeLessThan(order('first end'));
});
