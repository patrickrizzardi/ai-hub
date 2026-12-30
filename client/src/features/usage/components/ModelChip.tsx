import type { AgentUsageRow } from '@shared/validation/UsageStats';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';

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

export const AgentName = ({
  name,
  info,
}: {
  readonly name: string;
  readonly info: Pick<AgentUsageRow, 'model' | 'effort'> | undefined;
}): ReactElement => (
  <span className="flex min-w-0 items-center gap-2">
    <b className="truncate font-medium">{name}</b>
    {info === undefined ? null : <ModelChip row={info} />}
  </span>
);
