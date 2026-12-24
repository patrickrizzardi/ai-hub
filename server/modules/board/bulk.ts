import type { LessonView } from '../../../shared/validation/Lesson';
import { BoardError } from './errors';

export type Outcome<Value> =
  { ok: true; value: Value } | { ok: false; error: string; current: LessonView | null };

const attempt = async <Value>(work: () => Promise<Value>): Promise<Outcome<Value>> => {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    if (error instanceof BoardError) {
      const { current } = error;
      return {
        ok: false,
        error: error.message,
        current: current !== undefined && 'fromPlanId' in current ? current : null,
      };
    }
    console.error('A bulk item failed', error);
    return { ok: false, error: 'Something went wrong', current: null };
  }
};

export const inOrder = async <Item, Value>(
  items: ReadonlyArray<Item>,
  work: (item: Item) => Promise<Value>,
): Promise<Array<{ item: Item; outcome: Outcome<Value> }>> => {
  const results = [];
  for (const item of items) {
    results.push({ item, outcome: await attempt(async () => work(item)) });
  }
  return results;
};
