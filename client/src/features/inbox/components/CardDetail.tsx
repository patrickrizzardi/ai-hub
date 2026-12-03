import type { UnimportableRuleCard } from '@shared/validation/RuleSync';
import type { ReactElement } from 'react';

import { useRuleCardOutcome } from '../api/ruleCards';
import type { ApprovalDetailProps } from './ApprovalDetail';
import { ApprovalDetail } from './ApprovalDetail';
import type { ConflictDiffState } from './RuleConflictDiff';
import { RuleFileDetail } from './RuleFileDetail';

/**
 * A card in the Inbox's detail: an unimportable-rule card (one of the hub's open ones, or one the
 * owner has just fixed or dismissed here) opens its own view, where the owner corrects the file;
 * any other card opens the generic approval, whose Approve and Reject only move the card.
 */
export const CardDetail = ({
  ruleCard,
  conflictDiff,
  ...rest
}: ApprovalDetailProps & {
  readonly ruleCard: UnimportableRuleCard | undefined;
  /** The two versions of a rule-sync conflict, shown on the generic approval when this card is one. */
  readonly conflictDiff: ConflictDiffState;
}): ReactElement => {
  const outcome = useRuleCardOutcome(rest.task.id);
  if (ruleCard !== undefined || outcome !== null) {
    const { answered: _answered, ...ruleProps } = rest;
    return <RuleFileDetail {...ruleProps} card={ruleCard} outcome={outcome} />;
  }
  return <ApprovalDetail {...rest} conflictDiff={conflictDiff} />;
};
