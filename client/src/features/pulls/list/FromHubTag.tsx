import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

export const FromHubTag = (): ReactElement => (
  <span className="inline-flex h-6 items-center gap-1.5 justify-self-start rounded-chip border border-dashed border-control-edge px-2 text-small font-medium whitespace-nowrap text-prose [grid-area:chip] @max-[560px]:justify-self-end">
    <Icon name="hubRing" size={12} className="text-acc" />
    From the hub
  </span>
);
