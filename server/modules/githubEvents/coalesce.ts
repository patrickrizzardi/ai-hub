import { oneAtATime } from '../eventWork';

const works = new Map<string, () => Promise<void>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let underWay = 0;

const runOne = oneAtATime(async (key: string): Promise<void> => {
  underWay += 1;
  try {
    await works.get(key)?.();
  } catch (error) {
    console.warn(
      `Work for the GitHub delivery ${key} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    underWay -= 1;
  }
});

/*
 * A burst of deliveries for one key becomes one run of `work`, `delayMs` after the first, with the
 * newest work; a delivery that arrives while it runs asks for one more run right after it (the
 * second wait is oneAtATime's). Never rejects: a failure is logged.
 */
export const coalesceSoon = (key: string, delayMs: number, work: () => Promise<void>): void => {
  works.set(key, work);
  if (timers.has(key)) return;
  const timer = setTimeout(() => {
    timers.delete(key);
    void runOne(key);
  }, delayMs);
  timer.unref();
  timers.set(key, timer);
};

export const whenCoalescedWorkSettles = async (): Promise<void> => {
  while (timers.size > 0 || underWay > 0) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
  }
};
