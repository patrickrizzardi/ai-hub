import type { AgentUsageRow } from '@shared/validation/UsageStats';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';

/** An agent's model and reasoning effort, as the Usage tables and cards show them beside its name. */
export const ModelChip = ({
  row,
}: {
  readonly row: Pick<AgentUsageRow, 'model' | 'effort'>;
}): ReactElement => (
  <Tooltip content="Model and reasoning effort">
    <Badge size="sm">
      {row.model} · {row.effort}
    </Badge>
  </Tooltip>
);
