type PollLimit =
  | { timeoutMs: number; tries?: never; unlimited?: never }
  | { tries: number; timeoutMs?: never; unlimited?: never }
  | { unlimited: true; timeoutMs?: never; tries?: never };

type PollOptions = PollLimit & {
  intervalMs: number;
  what?: string;
  evidence?: () => unknown;
};

const describeLimit = (options: PollLimit): string => {
  if (options.timeoutMs !== undefined) return `${options.timeoutMs} ms`;
  if (options.tries !== undefined) return `${options.tries} tries`;
  return 'no limit';
};

const poll = async <T>(
  probe: () => T | undefined | Promise<T | undefined>,
  options: PollLimit & { intervalMs: number },
): Promise<{ found: T } | undefined> => {
  const startedAt = performance.now();
  for (let attempt = 1; ; attempt += 1) {
    const found = await probe();
    if (found !== undefined) return { found };
    if (options.tries !== undefined && attempt >= options.tries) return undefined;
    if (options.timeoutMs !== undefined && performance.now() - startedAt > options.timeoutMs) {
      return undefined;
    }
    await Bun.sleep(options.intervalMs);
  }
};

const ranOut = (options: PollOptions): Error => {
  const state = options.evidence === undefined ? '' : `: ${JSON.stringify(options.evidence())}`;
  return new Error(
    `${options.what ?? 'the condition'} never held in ${describeLimit(options)}${state}`,
  );
};

export async function until(
  check: () => boolean | Promise<boolean>,
  options: PollOptions & { onTimeout: 'false' },
): Promise<boolean>;
export async function until(
  check: () => boolean | Promise<boolean>,
  options: PollOptions & { onTimeout?: 'throw' },
): Promise<void>;
export async function until(
  check: () => boolean | Promise<boolean>,
  options: PollOptions & { onTimeout?: 'throw' | 'false' },
): Promise<boolean | void> {
  const outcome = await poll(async () => ((await check()) ? true : undefined), options);
  if (options.onTimeout === 'false') return outcome !== undefined;
  if (outcome === undefined) throw ranOut(options);
}

export const untilFound = async <T>(
  find: () => T | undefined | Promise<T | undefined>,
  options: PollOptions,
): Promise<T> => {
  const outcome = await poll(find, options);
  if (outcome === undefined) throw ranOut(options);
  return outcome.found;
};
