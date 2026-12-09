import type { ChecklistItem } from '@shared/validation/SessionChecklist';
import type { TaskStatus } from '@shared/validation/Board';

const STATUS_RANK: Record<TaskStatus, number> = {
  done: 0,
  inReview: 1,
  needsReview: 2,
  inProgress: 3,
  blocked: 4,
  queued: 5,
  backlog: 6,
  parked: 7,
  cancelled: 8,
};

const byRankThenId = (a: ChecklistItem, b: ChecklistItem): number =>
  STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.id - b.id;

export const orderChecklist = (items: ReadonlyArray<ChecklistItem>): Array<ChecklistItem> => {
  const listed = new Set(items.map((item) => item.id));
  const waitingOn = new Map(
    items.map((item) => [
      item.id,
      new Set(item.dependsOn.filter((id) => listed.has(id) && id !== item.id)),
    ]),
  );
  const ordered: Array<ChecklistItem> = [];
  const placed = new Set<number>();
  const remaining = [...items];
  while (remaining.length > 0) {
    const free = remaining.filter((item) =>
      [...(waitingOn.get(item.id) ?? [])].every((id) => placed.has(id)),
    );
    const [next] = [...(free.length === 0 ? remaining : free)].sort(byRankThenId);
    if (next === undefined) break;
    ordered.push(next);
    placed.add(next.id);
    remaining.splice(remaining.indexOf(next), 1);
  }
  return ordered;
};
