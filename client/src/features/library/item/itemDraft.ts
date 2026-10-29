import type { Rule, Runbook } from '../api/types';

export type Trigger = Rule['trigger'];

/** What the rule or runbook editor holds while editing: the body of its POST or PUT. */
export interface ItemDraft {
  readonly name: string;
  readonly description: string;
  readonly content: string;
  /** Rules only; a runbook has none. */
  readonly trigger: Trigger | null;
  readonly roleIds: ReadonlyArray<number>;
}

export const newItemDraft = (kind: 'rule' | 'runbook'): ItemDraft => ({
  name: '',
  description: '',
  content: '',
  trigger: kind === 'rule' ? { by: 'ALWAYS' } : null,
  roleIds: [],
});

export const draftFromItem = (item: Rule | Runbook): ItemDraft => ({
  name: item.name,
  description: item.description,
  content: item.content,
  trigger: 'trigger' in item ? item.trigger : null,
  roleIds: item.roleIds,
});

const sameTrigger = (a: Trigger | null, b: Trigger | null): boolean => {
  if (a === null || b === null) {
    return a === b;
  }
  if (a.by !== b.by) {
    return false;
  }
  return a.by !== 'GLOB' || (b.by === 'GLOB' && a.globs.join('\n') === b.globs.join('\n'));
};

/** True when saving would change the item; role order never counts as a change. */
export const isItemDirty = (draft: ItemDraft, saved: ItemDraft): boolean =>
  draft.name !== saved.name ||
  draft.description !== saved.description ||
  draft.content !== saved.content ||
  !sameTrigger(draft.trigger, saved.trigger) ||
  draft.roleIds.length !== saved.roleIds.length ||
  draft.roleIds.some((id) => !saved.roleIds.includes(id));

/** The request body: a runbook's carries no trigger. */
export const itemBody = (draft: ItemDraft, knownRoleIds: ReadonlySet<number>): object => {
  const roleIds = draft.roleIds.filter((id) => knownRoleIds.has(id));
  const shared = {
    name: draft.name,
    description: draft.description,
    content: draft.content,
    roleIds,
  };
  return draft.trigger === null ? shared : { ...shared, trigger: draft.trigger };
};

/**
 * Switching the trigger keeps any patterns typed so far for when Glob comes back; a GLOB trigger
 * starts with none (the save then asks for at least one).
 */
export const withTrigger = (
  draft: ItemDraft,
  by: Trigger['by'],
  globs: ReadonlyArray<string>,
): ItemDraft => ({
  ...draft,
  trigger: by === 'GLOB' ? { by, globs: [...globs] } : { by },
});
