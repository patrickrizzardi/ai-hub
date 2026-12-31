import { oneAtATime } from '../eventWork';
import { errorText } from '../../../shared/utils/errorText';

const works = new Map<string, () => Promise<void>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Set<Promise<void>>();

const runOne = oneAtATime(async (key: string): Promise<void> => {
  try {
    await works.get(key)?.();
  } catch (error) {
    console.warn(`Work for the GitHub delivery ${key} failed: ${errorText(error)}`);
  }
});

export const coalesceSoon = (key: string, delayMs: number, work: () => Promise<void>): void => {
  works.set(key, work);
  if (timers.has(key)) return;
  const timer = setTimeout(() => {
    timers.delete(key);
    const done: Promise<void> = runOne(key)
      .catch((error: unknown) => {
        console.error(`The GitHub delivery work ${key} failed`, error);
      })
      .finally(() => {
        running.delete(done);
      });
    running.add(done);
  }, delayMs);
  timer.unref();
  timers.set(key, timer);
};

export const whenCoalescedWorkSettles = async (): Promise<void> => {
  while (timers.size > 0 || running.size > 0) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
  }
};
