import type { IconName } from '@/components/ui/Icon';
import type { MergeApproval } from '@shared/validation/Project';

import type { VerdictKind } from '../logic/proofModel';

export interface VerdictLook {
  readonly word: string;
  readonly icon: IconName;
  readonly box: string;
  readonly text: string;
  readonly title: string | null;
}

const verdictLooks: Record<VerdictKind, VerdictLook> = {
  needsChief: {
    word: 'Needs Chief',
    icon: 'door',
    box: 'bg-warn-wash border-warn-hair',
    text: 'text-warn',
    title: null,
  },
  wouldAutoMerge: {
    word: 'Would auto-merge',
    icon: 'checkCircle',
    box: 'bg-ok-soft border-ok-edge',
    text: 'text-ok',
    title: null,
  },
  notReady: {
    word: 'Waiting: project not ready',
    icon: 'door',
    box: 'bg-sunken border-hair',
    text: 'text-muted',
    title: null,
  },
  noProof: {
    word: 'No proof',
    icon: 'crossCircle',
    box: 'bg-crit-wash border-crit-edge',
    text: 'text-crit',
    title: null,
  },
};

const mergesItselfLook: VerdictLook = {
  ...verdictLooks.notReady,
  word: 'Merges itself',
  icon: 'door',
  title: 'One-way door, merges itself: the merge switch is never ask',
};

export const verdictLookOf = (kind: VerdictKind, merge: MergeApproval | null): VerdictLook =>
  kind === 'needsChief' && merge === 'never' ? mergesItselfLook : verdictLooks[kind];
