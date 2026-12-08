import { expect, test } from 'bun:test';
import { holdProjectCache } from './projectCacheUse';

const trimLog = (): { trim: () => Promise<void>; runs: () => number } => {
  let runs = 0;
  return {
    trim: async () => {
      runs += 1;
    },
    runs: () => runs,
  };
};

test('High: a cache is trimmed only while no launch of its project is live, so a running launch never loses a unit', async () => {
  const { trim, runs } = trimLog();
  const first = await holdProjectCache('use-a', trim);
  expect(runs()).toBe(1);
  const second = await holdProjectCache('use-a', trim);
  const third = await holdProjectCache('use-a', trim);
  expect(runs()).toBe(1);
  first();
  second();
  const afterOthers = await holdProjectCache('use-a', trim);
  expect(runs()).toBe(1);
  third();
  afterOthers();
  const quiet = await holdProjectCache('use-a', trim);
  expect(runs()).toBe(2);
  quiet();
});

test('a release is counted once, and another project is trimmed on its own', async () => {
  const { trim, runs } = trimLog();
  const held = await holdProjectCache('use-b', trim);
  const other = await holdProjectCache('use-c', trim);
  expect(runs()).toBe(2);
  held();
  held();
  const second = await holdProjectCache('use-b', trim);
  expect(runs()).toBe(3);
  second();
  other();
});

test('High: a launch starting during a trim waits for it, so it never mounts a unit being deleted', async () => {
  const events: Array<string> = [];
  let finishTrim: () => void = () => undefined;
  const slowTrim = async (): Promise<void> => {
    events.push('trim starts');
    await new Promise<void>((resolve) => {
      finishTrim = resolve;
    });
    events.push('trim ends');
  };
  const first = holdProjectCache('use-d', slowTrim).then((release) => {
    events.push('first holds');
    return release;
  });
  const second = holdProjectCache('use-d', slowTrim).then((release) => {
    events.push('second holds');
    return release;
  });
  await Promise.resolve();
  expect(events).toEqual(['trim starts']);
  finishTrim();
  const releases = await Promise.all([first, second]);
  expect(events).toEqual(['trim starts', 'trim ends', 'first holds', 'second holds']);
  for (const release of releases) release();
});

test('a failing trim gives the hold back and fails the launch that ran it', async () => {
  const failing = async (): Promise<void> => {
    throw new Error('trim failed');
  };
  await expect(holdProjectCache('use-e', failing)).rejects.toThrow('trim failed');
  const { trim, runs } = trimLog();
  const next = await holdProjectCache('use-e', trim);
  expect(runs()).toBe(1);
  next();
});
