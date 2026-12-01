import type { Options } from 'prettier';

/*
 * Prettier off the hub's main thread, with a time limit. Prettier's markdown parser is quadratic on
 * some input (40 KB of `[` takes about 18 s, the 2 MB the sync reads hours), and it runs
 * synchronously: on the main thread one repository's rule file would stall the whole hub. Each
 * formatter gets its own worker (prettierWorker.ts), so a slow repository only holds up its own
 * pass; a call past FORMAT_TIMEOUT_MS ends the worker, and every later call to that formatter is
 * refused at once rather than spending the limit again on the same commit's files.
 */

export interface FormatRequest {
  text: string;
  options: Options;
}

export type FormatReply = { ok: true; text: string } | { ok: false; why: string };

// Far above a real rule file (tens of milliseconds), far below a stalled pass.
export const FORMAT_TIMEOUT_MS = 5_000;
// An idle worker is ended; the next call starts another (tens of milliseconds).
const IDLE_MS = 5_000;

export type OffThreadFormat = (text: string, options: Options) => Promise<FormatReply>;

/*
 * A formatter whose calls run one at a time in its own worker. O(1) per call besides Prettier's own
 * work; one worker while busy, none once idle.
 */
export const offThreadFormat = (timeoutMs: number = FORMAT_TIMEOUT_MS): OffThreadFormat => {
  let worker: Worker | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let refusal: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const endWorker = (): void => {
    worker?.terminate();
    worker = null;
  };

  const runOne = async (request: FormatRequest): Promise<FormatReply> => {
    if (refusal !== null) return { ok: false, why: refusal };
    if (idleTimer !== null) clearTimeout(idleTimer);
    const running = worker ?? new Worker(new URL('./prettierWorker.ts', import.meta.url).href);
    running.unref();
    worker = running;
    return new Promise<FormatReply>((resolve) => {
      const limit = setTimeout(() => {
        endWorker();
        refusal = `Prettier took longer than ${timeoutMs / 1000} s on one file of this commit`;
        resolve({ ok: false, why: refusal });
      }, timeoutMs);
      running.onmessage = (event: MessageEvent<FormatReply>): void => {
        clearTimeout(limit);
        resolve(event.data);
      };
      running.onerror = (event: ErrorEvent): void => {
        clearTimeout(limit);
        endWorker();
        resolve({ ok: false, why: `the formatting worker failed (${event.message})` });
      };
      running.postMessage(request);
    }).finally(() => {
      idleTimer = setTimeout(endWorker, IDLE_MS);
      idleTimer.unref();
    });
  };

  return async (text, options) => {
    const turn = queue.then(async () => runOne({ text, options }));
    queue = turn.catch(() => undefined);
    return turn;
  };
};
