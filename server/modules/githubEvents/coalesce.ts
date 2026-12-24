interface Entry {
  work: () => Promise<void>;
  running: boolean;
  again: boolean;
}

const entries = new Map<string, Entry>();

const schedule = (key: string, delayMs: number, entry: Entry): void => {
  setTimeout(() => {
    void run(key, delayMs, entry);
  }, delayMs).unref();
};

const run = async (key: string, delayMs: number, entry: Entry): Promise<void> => {
  entry.running = true;
  try {
    await entry.work();
  } catch (error) {
    console.warn(
      `Work for the GitHub delivery ${key} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    entry.running = false;
    if (entry.again) {
      entry.again = false;
      schedule(key, delayMs, entry);
    } else {
      entries.delete(key);
    }
  }
};

/*
 * A burst of deliveries for one key becomes one run of `work`, `delayMs` after the first; a
 * delivery that arrives while it runs asks for one more run right after it, with the newest work.
 * Never rejects: a failure is logged.
 */
export const coalesceSoon = (key: string, delayMs: number, work: () => Promise<void>): void => {
  const entry = entries.get(key);
  if (entry === undefined) {
    const fresh: Entry = { work, running: false, again: false };
    entries.set(key, fresh);
    schedule(key, delayMs, fresh);
    return;
  }
  entry.work = work;
  if (entry.running) entry.again = true;
};

export const whenCoalescedWorkSettles = async (): Promise<void> => {
  while (entries.size > 0) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
  }
};
