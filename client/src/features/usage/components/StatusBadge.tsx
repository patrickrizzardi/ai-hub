import type { ReactElement } from 'react';

import type { BadgeTone } from '@/components/ui/Badge';
import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';

import type { ChipTone, StatusChip } from '../logic/format';

const tones: Readonly<Record<ChipTone, BadgeTone>> = {
  neutral: 'neutral',
  accent: 'accent',
  ok: 'ok',
  warn: 'warn',
};

/** A status chip (Running, Done, Needs you, 3 findings): a small badge, with a pulsing dot while live. */
export const StatusBadge = ({ chip }: { readonly chip: StatusChip }): ReactElement => {
  const badge = (
    <Badge size="sm" tone={tones[chip.tone]}>
      {chip.live ? <i className="size-1.5 animate-pulse-dot rounded-round bg-ok" /> : null}
      {chip.label}
    </Badge>
  );
  return chip.tip === undefined ? badge : <Tooltip content={chip.tip}>{badge}</Tooltip>;
};
