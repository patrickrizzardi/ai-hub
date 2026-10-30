import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { AgentStatus } from './AgentStatus';
import { AgentStatusMark, stepTones } from './AgentStatus';
import { ListBox, ListItem } from './ListItem';

export interface AgentNode {
  readonly id: string;
  /** 0 is the agent you talk to, 1 an agent it dispatched, 2 one of that agent's own. */
  readonly depth: 0 | 1 | 2;
  readonly name: string;
  readonly task: string;
  readonly status: AgentStatus;
  /** Its current step: "▸ Reading client/state/sessions.ts". */
  readonly step: string;
  /** "3:41". */
  readonly elapsed: string;
}

/**
 * The dispatch tree: every agent and the ones it dispatched, parent first, each with its status
 * and current step. A finished agent stays in the list, dimmed. It is a ListBox, so the arrow keys
 * move through it and Enter opens the highlighted agent.
 */
export const AgentTree = ({
  nodes,
  selectedId,
  onSelect,
}: {
  readonly nodes: ReadonlyArray<AgentNode>;
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}): ReactElement => (
  <div className="flex max-h-[45%] min-h-0 flex-none flex-col border-b border-line py-1.5">
    <ListBox aria-label="Agents">
      {nodes.map((node) => (
        <ListItem
          key={node.id}
          depth={node.depth}
          dimmed={node.status === 'done'}
          selected={node.id === selectedId}
          onSelect={() => onSelect(node.id)}
          leading={<AgentStatusMark status={node.status} />}
          title={
            <>
              <b className="mr-2 font-semibold">{node.name}</b>
              <span className="font-normal text-dim">{node.task}</span>
            </>
          }
          trailing={node.elapsed}
          meta={
            <span className={cx('font-mono text-small', stepTones[node.status])}>{node.step}</span>
          }
        />
      ))}
    </ListBox>
  </div>
);
