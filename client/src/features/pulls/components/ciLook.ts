import type { IconName } from '@/components/ui/Icon';

import type { CiSummary } from '../logic/proofModel';

export const ciLook: Record<
  CiSummary['state'],
  { readonly title: string; readonly icon: IconName; readonly tone: string }
> = {
  passed: { title: 'CI passed', icon: 'checkCircle', tone: 'text-ok' },
  failed: { title: 'CI failed', icon: 'crossCircle', tone: 'text-crit' },
  running: { title: 'CI running', icon: 'clock', tone: 'text-dim' },
  none: { title: 'No CI result', icon: 'clock', tone: 'text-dim' },
};
