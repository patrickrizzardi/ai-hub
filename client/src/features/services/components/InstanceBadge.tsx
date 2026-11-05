import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';

import type { StateBadge } from '../logic/instances';

/**
 * An instance's state as the chip every attachment and instance row shows: a dot or a spinner, the
 * word. It is not a live region: a row's state is read with the row, and a list of them would
 * chatter on every push.
 */
export const InstanceBadge = ({ badge }: { readonly badge: StateBadge }): ReactElement => (
  <Badge tone={badge.tone} size="sm">
    {badge.dot ? <span aria-hidden="true" className="size-1.5 rounded-round bg-ok" /> : null}
    {badge.spinner ? (
      <span
        aria-hidden="true"
        className="size-2.5 animate-spinner rounded-round border-[1.5px] border-transparent border-t-current"
      />
    ) : null}
    {badge.label}
  </Badge>
);
