import type { RuleFileProblem, UnimportableRuleCard } from '@shared/validation/RuleSync';
import { useState } from 'react';

import { useDebounced } from '@/lib/useDebounced';

import { useRuleFieldsCheck } from '../api/ruleCards';
import type { RuleFormValues } from '../logic/ruleCard';
import { editsOf, isEdited } from '../logic/ruleCard';

/** How long the typed text holds still before the hub is asked about it. */
const CHECK_DELAY_MS = 300;

/**
 * The owner's edit of an unimportable-rule card's fields: what is typed, which fields that changes,
 * and what the hub says is wrong with the file if it were applied. With nothing changed the file's
 * own problems stand and nothing is asked. `canFix` is true only when the hub's answer is for the
 * text now in the fields and finds nothing wrong: the hub, not the browser, decides.
 */
export const useRuleEdit = (
  card: UnimportableRuleCard,
): {
  readonly values: RuleFormValues;
  readonly setValues: (next: RuleFormValues) => void;
  readonly edits: ReturnType<typeof editsOf>;
  readonly checking: boolean;
  readonly problems: ReadonlyArray<RuleFileProblem>;
  readonly canFix: boolean;
  readonly checkError: Error | null;
} => {
  const { fields } = card;
  const [values, setValues] = useState<RuleFormValues>({
    name: fields?.name ?? '',
    description: fields?.description ?? '',
  });
  const edits = fields === null ? {} : editsOf(fields, values);
  const edited = isEdited(edits);
  const typed = JSON.stringify(edits);
  const settled = useDebounced(typed, CHECK_DELAY_MS);
  const check = useRuleFieldsCheck(card.taskId, edited && settled === typed ? edits : null);
  const checking = edited && (settled !== typed || check.isPending);
  const problems = edited ? (check.data?.problems ?? []) : card.problems;
  return {
    values,
    setValues,
    edits,
    checking,
    problems,
    canFix: card.fixable && edited && !checking && check.isSuccess && problems.length === 0,
    checkError: check.error,
  };
};
