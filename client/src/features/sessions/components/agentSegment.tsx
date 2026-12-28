import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';

import type { Agent } from '../../library/api/types';

export const agentSegment = (
  agent: Agent,
  tip: string,
): { value: string; label: ReactElement; tip: string } => ({
  value: String(agent.id),
  tip,
  label: (
    <>
      <b className="text-row font-medium">{agent.name}</b>
      {agent.description === null ? null : (
        <span className="text-small leading-[1.35] font-normal text-dim">{agent.description}</span>
      )}
      <span className="flex flex-wrap gap-1">
        <Badge size="sm" mono>
          {agent.defaultModel}
        </Badge>
        <Badge size="sm" mono>
          effort {agent.defaultEffort}
        </Badge>
      </span>
    </>
  ),
});
