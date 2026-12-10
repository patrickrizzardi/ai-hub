import type { IconName } from '@/components/ui/Icon';

import type { VerdictKind } from '../logic/proofModel';

export interface VerdictLook {
  readonly word: string;
  readonly icon: IconName;
  readonly box: string;
  readonly text: string;
}

export const verdictLooks: Record<VerdictKind, VerdictLook> = {
  needsChief: {
    word: 'Needs Chief',
    icon: 'door',
    box: 'bg-warn-wash border-warn-hair',
    text: 'text-warn',
  },
  wouldAutoMerge: {
    word: 'Would auto-merge',
    icon: 'checkCircle',
    box: 'bg-ok-soft border-ok-edge',
    text: 'text-ok',
  },
  notReady: {
    word: 'Waiting: project not ready',
    icon: 'door',
    box: 'bg-sunken border-hair',
    text: 'text-muted',
  },
  noProof: {
    word: 'No proof',
    icon: 'crossCircle',
    box: 'bg-crit-wash border-crit-edge',
    text: 'text-crit',
  },
};
