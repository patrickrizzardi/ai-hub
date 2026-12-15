import type { TaskStatus } from '@shared/validation/Board';
import type { ChecklistItem } from '@shared/validation/SessionChecklist';

export const COLLAPSED_ROWS = 5;

const SET_ASIDE: ReadonlySet<TaskStatus> = new Set(['cancelled', 'parked']);

export interface ChecklistWindow {
  readonly rows: ReadonlyArray<ChecklistItem>;
  readonly listed: number;
  readonly done: number;
  readonly counted: number;
}

export const windowOf = (
  ordered: ReadonlyArray<ChecklistItem>,
  { hideDone, expanded }: { readonly hideDone: boolean; readonly expanded: boolean },
): ChecklistWindow => {
  const counted = ordered.filter((item) => !SET_ASIDE.has(item.status));
  const candidates = hideDone
    ? ordered.filter((item) => item.status !== 'done' && !SET_ASIDE.has(item.status))
    : ordered;
  let rows = candidates;
  if (!expanded) {
    const firstOpen = candidates.findIndex((item) => item.status !== 'done');
    const open = firstOpen === -1 ? candidates.length : firstOpen;
    const start = Math.max(0, Math.min(open - 1, candidates.length - COLLAPSED_ROWS));
    rows = candidates.slice(start, start + COLLAPSED_ROWS);
  }
  return {
    rows,
    listed: candidates.length,
    done: counted.filter((item) => item.status === 'done').length,
    counted: counted.length,
  };
};
