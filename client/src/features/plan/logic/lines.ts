import type { BoardPlanPageView } from '@shared/validation/Board';
import * as v from 'valibot';

export interface LineOfEffort {
  readonly key: string;
  readonly goal: string;
  readonly after: ReadonlyArray<string>;
  readonly exit: ReadonlyArray<string>;
}

const StoredLinesSchema = v.object({
  lines: v.array(
    v.object({
      key: v.string(),
      goal: v.string(),
      after: v.array(v.string()),
      exit: v.array(v.string()),
    }),
  ),
});

export const linesOf = (
  page: BoardPlanPageView | undefined,
): ReadonlyArray<LineOfEffort> | null => {
  const answers = page?.styleFields?.['answers'];
  if (typeof answers !== 'object' || answers === null) {
    return null;
  }
  const parsed = v.safeParse(StoredLinesSchema, (answers as Record<string, unknown>)['S7']);
  return parsed.success ? parsed.output.lines : null;
};
