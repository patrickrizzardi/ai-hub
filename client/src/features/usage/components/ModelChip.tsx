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

/** An agent's name with its model chip beside it, for the first cell of a tab's per-agent table. */
export const AgentName = ({
  name,
  info,
}: {
  readonly name: string;
  /** Null for a name that is not an agent, or an agent not read yet: the name stands alone. */
  readonly info: Pick<AgentUsageRow, 'model' | 'effort'> | undefined;
}): ReactElement => (
  <span className="flex min-w-0 items-center gap-2">
    <b className="truncate font-medium">{name}</b>
    {info === undefined ? null : <ModelChip row={info} />}
  </span>
);
