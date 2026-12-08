import { query, startup } from '@anthropic-ai/claude-agent-sdk';
import type { Options, SDKResultMessage, WarmQuery } from '@anthropic-ai/claude-agent-sdk';

/*
 * Warm CLI handles for the relevance picker. A pick through the SDK's query() boots a CLI process
 * first, about 0.7 s of a 1.4 to 2.5 s pick when the host is idle, and far more when it is loaded
 * (live: timeouts ran 11 to 26% at load 4 to 8 and 73 to 93% at load 50 to 76, on 16 cores). This
 * pool keeps one CLI booted ahead of the next pick, so that pick only sends its message.
 *
 * A started CLI has its options fixed, and the picker's system prompt (an agent's rules, or its notes)
 * and its env (the account's token) are part of them, so a handle is good for one (token, system
 * prompt) pair only: that pair is its key. A handle is used once: a pick takes it out of the pool
 * (never back in, whatever happened to it) and the pool boots one replacement for the same key in
 * the background, which no pick and no message waits for. A pick with no handle for its key boots
 * cold, exactly as before the pool.
 *
 * Bounds, all in memory only: one idle handle per key, at most MAX_IDLE_HANDLES in all (the least
 * recently used one is closed to make room), and a handle idle for IDLE_LIMIT_MS is closed. A
 * token change is a new key, and the old key's handle ages out through the idle limit.
 *
 * Recovery: a warm handle whose process died, whose query() throws or whose stream ends with no
 * result is discarded and the same pick boots cold, inside the caller's own timeout. A pick whose
 * signal aborts closes the process it is using. A background boot that fails is logged and leaves
 * no handle. Every idle handle is closed on 'exit', SIGINT and SIGTERM, and none is started after.
 */

// The most idle CLIs kept at once. An idle CLI is about 250 MB resident (measured on the hub's
// host, which has about 55 GB free) and about 20 to 30 agent and account pairs exist. An agent with
// notes keeps two (its rules call and its notes call have prompts of their own), so 12 holds the
// busiest pairs as 8 did before the split (about 3 GB), and a pair idle long enough to be evicted
// just boots cold.
export const MAX_IDLE_HANDLES = 12;

// How long an idle handle is kept before its process is closed: 10 minutes, so a conversation
// that sends a message every few minutes stays warm and an agent nobody talks to holds no memory.
export const IDLE_LIMIT_MS = 10 * 60 * 1000;

interface IdleHandle {
  warmup: WarmQuery;
  expiry: ReturnType<typeof setTimeout>;
}

// Insertion order is use order: a handle is only ever added fresh, so the first entry is the one
// idle longest, the one the cap evicts.
const idle = new Map<string, IdleHandle>();
const booting = new Set<string>();
let shutDown = false;
let shutdownRegistered = false;

const keyOf = (token: string, systemPrompt: string): string =>
  JSON.stringify([token, systemPrompt]);

const closeQuietly = (warmup: WarmQuery): void => {
  try {
    warmup.close();
  } catch (error) {
    console.error('Closing a warm picker handle failed', error);
  }
};

const drop = (key: string): void => {
  const handle = idle.get(key);
  if (handle === undefined) return;
  idle.delete(key);
  clearTimeout(handle.expiry);
  closeQuietly(handle.warmup);
};

export const closeIdleHandles = (): void => {
  for (const key of [...idle.keys()]) drop(key);
};

const park = (key: string, warmup: WarmQuery): void => {
  const oldest = idle.keys().next();
  if (idle.size >= MAX_IDLE_HANDLES && oldest.done !== true) drop(oldest.value);
  const expiry = setTimeout(() => {
    drop(key);
  }, IDLE_LIMIT_MS);
  // an idle handle never keeps the process alive
  expiry.unref();
  idle.set(key, { warmup, expiry });
};

/*
 * Closes every idle handle on 'exit' and on SIGINT and SIGTERM, registered once on first use, with
 * the same signal handling as the picker's folder (haikuPicker.ts pickerFolder): 'exit' alone never
 * runs when the web server's signal handler waits out its graceful-shutdown time, a handler
 * replaces the signal's default of ending the process, so it hands the signal back once nothing
 * else listens for it. After it, no new handle is started.
 */
const registerShutdown = (): void => {
  if (shutdownRegistered) return;
  shutdownRegistered = true;
  const shutdown = (): void => {
    shutDown = true;
    closeIdleHandles();
  };
  process.once('exit', shutdown);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      shutdown();
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    });
  }
};

// Boots the replacement for `key` in the background: at most one at a time per key, none when the
// key already has an idle handle, and a failure is logged and leaves no handle.
const refill = (key: string, options: Options): void => {
  if (shutDown || booting.has(key) || idle.has(key)) return;
  booting.add(key);
  startup({ options })
    .then((warmup) => {
      booting.delete(key);
      if (shutDown) closeQuietly(warmup);
      else park(key, warmup);
    })
    .catch((error: unknown) => {
      booting.delete(key);
      console.error('Booting a warm picker handle failed', error);
    });
};

// The first result message of a query, null when its stream ends without one. Closes the process.
const resultOf = async (response: ReturnType<typeof query>): Promise<SDKResultMessage | null> => {
  for await (const message of response) {
    if (message.type === 'result') return message;
  }
  return null;
};

export interface CliRequest {
  // the Claude token the CLI runs on, the first half of the handle's key; `options.env` carries it
  token: string;
  // the second half of the key, and the CLI's system prompt
  systemPrompt: string;
  // everything else the CLI is started with, with no abortController: a warm handle is started
  // before its pick exists, so an abort closes the process instead
  options: Omit<Options, 'systemPrompt' | 'abortController'>;
  prompt: string;
  signal: AbortSignal;
  // false for a call nobody waits on, such as a session's title (sessions/sessionNamer.ts): it
  // neither takes a handle nor starts a replacement, so it holds no idle CLI (about 250 MB for up
  // to IDLE_LIMIT_MS) and takes no slot from the pickers' handles. Absent: true
  warm?: boolean;
}

/*
 * Sends `prompt` to a CLI and returns its result message: the key's warm handle when there is one,
 * else a CLI booted for this call (always, with `warm` false). null when the stream ended with no result (also after an abort).
 * A cold CLI's own failure is thrown, as query() throws it. Either way the process used is closed
 * before this returns, and, with `warm` not false, a replacement is started in the background for
 * the next pick.
 * O(1) time and memory apart from the CLI processes themselves, at most MAX_IDLE_HANDLES idle.
 */
export const resultOnCli = async (request: CliRequest): Promise<SDKResultMessage | null> => {
  const { token, systemPrompt, options, prompt, signal, warm = true } = request;
  const key = keyOf(token, systemPrompt);
  const fullOptions: Options = { ...options, systemPrompt };
  const handle = warm ? idle.get(key) : undefined;
  if (handle !== undefined) {
    idle.delete(key);
    clearTimeout(handle.expiry);
  }
  if (warm) {
    registerShutdown();
    // whatever happens to this pick, the next one finds a handle booting or booted
    // its own copy: the SDK writes into the env and settings objects it is given, and the pick uses
    // fullOptions
    refill(key, structuredClone(fullOptions));
  }

  const run = async (response: ReturnType<typeof query>): Promise<SDKResultMessage | null> => {
    const stop = (): void => {
      response.close();
    };
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    try {
      return await resultOf(response);
    } finally {
      signal.removeEventListener('abort', stop);
      response.close();
    }
  };

  if (handle !== undefined) {
    try {
      const result = await run(handle.warmup.query(prompt));
      if (result !== null || signal.aborted) return result;
      console.error('A warm picker handle ended without a result; booting a new CLI');
    } catch (error) {
      if (signal.aborted) return null;
      console.error('A warm picker handle failed; booting a new CLI', error);
    } finally {
      // closes a handle whose query() never started; a used one is closed already
      closeQuietly(handle.warmup);
    }
  }
  const abortController = new AbortController();
  const stop = (): void => {
    abortController.abort();
  };
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await run(query({ prompt, options: { ...fullOptions, abortController } }));
  } finally {
    signal.removeEventListener('abort', stop);
  }
};
