import type { BulkAgentChanges } from '@shared/validation/BulkAgent';

import type { Effort, Model } from './agentDraft';

/*
 * Bulk edit's staged changes: nothing is written as boxes are ticked. Each item a list shows is
 * kept as it is on every agent, added to all, or removed from all; the model and effort are kept
 * or set on all. The staged set becomes the body of the preview and of the all-or-nothing save.
 */

export type ListField = 'roles' | 'rules' | 'runbooks' | 'tools' | 'projects';
export type ItemChange = 'add' | 'remove' | 'keep';

export interface StagedList<Id> {
  readonly add: ReadonlyArray<Id>;
  readonly remove: ReadonlyArray<Id>;
}

export interface Staged {
  readonly defaultModel: Model | null;
  readonly defaultEffort: Effort | null;
  readonly roles: StagedList<number>;
  readonly rules: StagedList<number>;
  readonly runbooks: StagedList<number>;
  readonly tools: StagedList<string>;
  readonly projects: StagedList<number>;
}

const none = { add: [], remove: [] } as const;

export const emptyStaged: Staged = {
  defaultModel: null,
  defaultEffort: null,
  roles: none,
  rules: none,
  runbooks: none,
  tools: none,
  projects: none,
};

export type StagedAction =
  | { readonly type: 'setModel'; readonly value: Model | null }
  | { readonly type: 'setEffort'; readonly value: Effort | null }
  | {
      readonly type: 'setItem';
      readonly field: ListField;
      readonly id: number | string;
      readonly change: ItemChange;
    }
  | { readonly type: 'reset' };

export const itemChange = <Id>(list: StagedList<Id>, id: Id): ItemChange => {
  if (list.add.includes(id)) {
    return 'add';
  }
  return list.remove.includes(id) ? 'remove' : 'keep';
};

const withChange = <Id>(list: StagedList<Id>, id: Id, change: ItemChange): StagedList<Id> => ({
  add:
    change === 'add' ? [...list.add.filter((x) => x !== id), id] : list.add.filter((x) => x !== id),
  remove:
    change === 'remove'
      ? [...list.remove.filter((x) => x !== id), id]
      : list.remove.filter((x) => x !== id),
});

export const stagedReducer = (staged: Staged, action: StagedAction): Staged => {
  switch (action.type) {
    case 'setModel':
      return { ...staged, defaultModel: action.value };
    case 'setEffort':
      return { ...staged, defaultEffort: action.value };
    case 'setItem':
      return {
        ...staged,
        [action.field]: withChange<number | string>(staged[action.field], action.id, action.change),
      };
    case 'reset':
      return emptyStaged;
    default:
      return staged;
  }
};

// The staged lists whose ids name rows that can be deleted while bulk edit has them staged.
export type DeletableField = 'roles' | 'rules' | 'runbooks' | 'projects';

/**
 * The staging without ids that no longer exist. A role, rule, runbook or project deleted while bulk
 * edit has it staged would otherwise stay in the request, and the server answers a deleted id with
 * 404, so neither the review nor the save could be reached again. Returns `staged` itself when
 * nothing is dropped; a field whose list is not loaded yet (undefined) drops nothing.
 */
export const pruneDeleted = (
  staged: Staged,
  known: Readonly<Partial<Record<DeletableField, ReadonlySet<number> | undefined>>>,
): Staged => {
  let next = staged;
  for (const field of ['roles', 'rules', 'runbooks', 'projects'] as const) {
    const ids = known[field];
    if (ids === undefined) {
      continue;
    }
    const { add, remove } = staged[field];
    const keep = (id: number): boolean => ids.has(id);
    if (!add.every(keep) || !remove.every(keep)) {
      next = { ...next, [field]: { add: add.filter(keep), remove: remove.filter(keep) } };
    }
  }
  return next;
};

/**
 * What one click on an item's box stages next, given how many of the `total` selected agents have
 * it today. A box some have goes to all, then to none, then back to each as it was; a box all or
 * none have toggles between the other end and as it was.
 */
export const nextItemChange = (current: ItemChange, have: number, total: number): ItemChange => {
  if (have >= total) {
    return current === 'remove' ? 'keep' : 'remove';
  }
  if (have <= 0) {
    return current === 'add' ? 'keep' : 'add';
  }
  const cycle: Record<ItemChange, ItemChange> = { keep: 'add', add: 'remove', remove: 'keep' };
  return cycle[current];
};

/** The box as the selection will be after the save: ticked, unticked, or half for "some". */
export const shownCheck = (
  change: ItemChange,
  have: number,
  total: number,
): boolean | 'indeterminate' => {
  if (change !== 'keep') {
    return change === 'add';
  }
  if (have >= total) {
    return true;
  }
  return have <= 0 ? false : 'indeterminate';
};

const listCount = (list: StagedList<unknown>): number => list.add.length + list.remove.length;

/** How many changes each tab holds, for its badge, and in all. */
export const stagedCounts = (
  staged: Staged,
): {
  identity: number;
  tools: number;
  rules: number;
  runbooks: number;
  projects: number;
  total: number;
} => {
  const identity =
    (staged.defaultModel === null ? 0 : 1) +
    (staged.defaultEffort === null ? 0 : 1) +
    listCount(staged.roles);
  const counts = {
    identity,
    tools: listCount(staged.tools),
    rules: listCount(staged.rules),
    runbooks: listCount(staged.runbooks),
    projects: listCount(staged.projects),
  };
  return {
    ...counts,
    total: counts.identity + counts.tools + counts.rules + counts.runbooks + counts.projects,
  };
};

const sortedIds = (ids: ReadonlyArray<number>): Array<number> => [...ids].sort((a, b) => a - b);
const sortedNames = (names: ReadonlyArray<string>): Array<string> =>
  [...names].sort((a, b) => (a < b ? -1 : 1));

/** The staged roles as the body of a roles-only bulk edit's `roles`; null when none is staged. */
export const toRoleChanges = (
  staged: Staged,
): { add: Array<number>; remove: Array<number> } | null =>
  listCount(staged.roles) === 0
    ? null
    : { add: sortedIds(staged.roles.add), remove: sortedIds(staged.roles.remove) };

/**
 * The staged set as the bulk body's `changes`: a field nobody touched is left out (each agent
 * keeps its own), and lists are in canonical order, so the same staging is the same request.
 * Null when nothing is staged.
 */
export const toChanges = (staged: Staged): BulkAgentChanges | null => {
  if (stagedCounts(staged).total === 0) {
    return null;
  }
  const changes: Record<string, unknown> = {};
  if (staged.defaultModel !== null) {
    changes['defaultModel'] = staged.defaultModel;
  }
  if (staged.defaultEffort !== null) {
    changes['defaultEffort'] = staged.defaultEffort;
  }
  for (const field of ['roles', 'rules', 'runbooks', 'projects'] as const) {
    const list = staged[field];
    if (listCount(list) > 0) {
      changes[field] = { add: sortedIds(list.add), remove: sortedIds(list.remove) };
    }
  }
  if (listCount(staged.tools) > 0) {
    changes['tools'] = {
      add: sortedNames(staged.tools.add),
      remove: sortedNames(staged.tools.remove),
    };
  }
  return changes;
};
