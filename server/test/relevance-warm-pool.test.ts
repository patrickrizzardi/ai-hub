import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';

/*
 * The relevance picker's warm CLI handles (modules/relevance/warmPool.ts) under the real picker
 * (haikuPicker.ts). Medium tier: a pick is on every message of an agent with RELEVANCE rules, and
 * a pool that hands out the wrong or a dead CLI costs the message its rules. Only the SDK's
 * `startup` and `query` are replaced, by fakes that count the processes they would have started;
 * no process runs and no database is used.
 */

type FakeQuery = AsyncIterable<unknown> & { close: () => void };

interface FakeHandle {
  token: string | undefined;
  systemPrompt: unknown;
  queries: number;
  closed: boolean;
  warm: { query: () => FakeQuery; close: () => void };
}

let cold = 0;
let handles: Array<FakeHandle> = [];
// how the next warm handle's query behaves; each handle reads it when it is started
let warmBehavior: 'answers' | 'throws' | 'ends' | 'hangs' = 'answers';

const answer = (): FakeQuery => ({
  close: () => undefined,
  async *[Symbol.asyncIterator]() {
    yield {
      type: 'result',
      subtype: 'success',
      result: '{"rules":[3]}',
      modelUsage: {},
      total_cost_usd: 0,
    };
  },
});

const fakeStartup = async ({
  options,
}: {
  options: { env?: Record<string, string>; systemPrompt?: unknown };
}): Promise<FakeHandle['warm']> => {
  const behavior = warmBehavior;
  const handle: FakeHandle = {
    token: options.env?.['CLAUDE_CODE_OAUTH_TOKEN'],
    systemPrompt: options.systemPrompt,
    queries: 0,
    closed: false,
    warm: {
      close: () => {
        handle.closed = true;
      },
      query: () => {
        handle.queries += 1;
        if (behavior === 'throws') throw new Error('the CLI process died');
        if (behavior === 'ends') {
          return { close: () => undefined, async *[Symbol.asyncIterator]() {} };
        }
        if (behavior === 'hangs') {
          const stopped = Promise.withResolvers<void>();
          return {
            close: () => {
              handle.closed = true;
              stopped.resolve();
            },
            async *[Symbol.asyncIterator]() {
              await stopped.promise;
            },
          };
        }
        return answer();
      },
    },
  };
  handles.push(handle);
  return handle.warm;
};

beforeAll(async () => {
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: fakeStartup,
    query: () => {
      cold += 1;
      return answer();
    },
  }));
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  cold = 0;
  handles = [];
  warmBehavior = 'answers';
});

afterEach(async () => {
  const { closeIdleHandles } = await import('../modules/relevance/warmPool');
  closeIdleHandles();
});

const rulesNamed = (name: string): Array<{ id: number; name: string; description: string }> => [
  { id: 3, name, description: 'Applies always' },
];

const pickAs = async (
  token: string,
  name: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<number[]> => {
  const { haikuPicker } = await import('../modules/relevance/haikuPicker');
  const picked = await haikuPicker.pick('hello', rulesNamed(name), signal, {
    token: async () => token,
    notes: [],
    projectName: null,
  });
  return picked.ruleIds;
};

// the background boot of a replacement is nobody's to await; the test waits for it to land
const untilBooted = async (count: number): Promise<void> => {
  for (let wait = 0; wait < 50 && handles.length < count; wait += 1) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
  expect(handles.length).toBe(count);
};

// Bug caught: the pool never reusing a handle (every pick boots a CLI, as before), or reusing one
// across agents (the system prompt is an agent's rules) or accounts (the token is the account's),
// which would answer one agent's message from another agent's rule index or on another account.
test('a pick reuses the warm handle of its token and rules, and no other', async () => {
  expect(await pickAs('token-a', 'Alpha rule')).toEqual([3]);
  expect(cold).toBe(1);
  await untilBooted(1);

  expect(await pickAs('token-a', 'Alpha rule')).toEqual([3]);
  expect(cold).toBe(1);
  expect(handles[0]?.queries).toBe(1);
  expect(handles[0]?.token).toBe('token-a');
  await untilBooted(2);

  await pickAs('token-a', 'Beta rule');
  expect(cold).toBe(2);
  await pickAs('token-b', 'Alpha rule');
  expect(cold).toBe(3);
  expect(handles[1]?.queries).toBe(0);
});

// Bug caught: a crashed warm process (it died while idle, or its stream fails or ends with no
// result) failing the pick, which would cost the message its rules until the idle limit.
test.each(['throws', 'ends'] as const)(
  'a warm handle that %s costs the pick nothing: it answers through a cold boot',
  async (behavior) => {
    const error = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      warmBehavior = behavior;
      await pickAs('token-dead', 'Gamma rule');
      await untilBooted(1);
      const cliBefore = cold;

      expect(await pickAs('token-dead', 'Gamma rule')).toEqual([3]);
      expect(handles[0]?.queries).toBe(1);
      expect(handles[0]?.closed).toBe(true);
      expect(cold).toBe(cliBefore + 1);
    } finally {
      error.mockRestore();
    }
  },
);

// Bug caught: a hung CLI that a timed out pick leaves open and the pool then hands to every later
// pick of the same key, so one hang costs every message of that agent its rules, for good.
test('an aborted pick closes its handle and the next pick does not use it', async () => {
  // the handle booted behind the first pick hangs; the one behind the second answers
  warmBehavior = 'hangs';
  await pickAs('token-hang', 'Delta rule');
  await untilBooted(1);
  const hung = handles[0];
  warmBehavior = 'answers';
  expect(hung?.closed).toBe(false);
  const abort = new AbortController();
  const aborted = pickAs('token-hang', 'Delta rule', abort.signal);
  aborted.catch(() => undefined);
  await Promise.resolve();
  abort.abort();
  await aborted.catch(() => undefined);
  expect(hung?.closed).toBe(true);

  await untilBooted(2);
  expect(await pickAs('token-hang', 'Delta rule')).toEqual([3]);
  expect(hung?.queries).toBe(1);
  expect(handles[1]?.queries).toBe(1);
});

// Bug caught: the idle handles growing with every agent and account pair, each an idle CLI of about
// 250 MB, and never given back; the cap closes the least recently used one.
test('at most MAX_IDLE_HANDLES stay idle and the least recently used one is closed', async () => {
  const { MAX_IDLE_HANDLES } = await import('../modules/relevance/warmPool');
  for (let pair = 0; pair <= MAX_IDLE_HANDLES; pair += 1) {
    await pickAs(`token-cap-${pair}`, 'Epsilon rule');
    await untilBooted(pair + 1);
  }
  expect(handles.filter((handle) => handle.closed).length).toBe(1);
  expect(handles[0]?.closed).toBe(true);
});
