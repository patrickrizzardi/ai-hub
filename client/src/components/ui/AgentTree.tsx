import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { AgentStatus } from './AgentStatus';
import { Badge } from './Badge';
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
  /** Messages a held agent holds until Resume all; shown as a chip in place of the clock. */
  readonly waiting?: number;
  /**
   * An ancestor of a row the panel's filter keeps, shown only so the tree holds together: dimmed,
   * its name alone, still selectable.
   */
  readonly context?: boolean;
}

/**
 * The dispatch tree: every agent and the ones it dispatched, parent first, each with its status
 * and current step. A finished agent stays in the list, dimmed. It is a ListBox, so the arrow keys
 * move through it and Enter opens the highlighted agent. It takes the height its parent gives it.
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
  <div className="min-h-0 py-1.5">
    <ListBox aria-label="Agents">
      {nodes.map((node) =>
        node.context === true ? (
          <ListItem
            key={node.id}
            depth={node.depth}
            dimmed
            selected={node.id === selectedId}
            onSelect={() => onSelect(node.id)}
            leading={<AgentStatusMark status={node.status} />}
            title={<b className="font-semibold">{node.name}</b>}
          />
        ) : (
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
            trailing={
              node.waiting === undefined ? (
                node.elapsed
              ) : (
                <Badge tone="warn" size="sm" mono className="px-1.5 py-1">
                  {node.waiting} waiting
                </Badge>
              )
            }
            meta={
              <span className={cx('font-mono text-small', stepTones[node.status])}>
                {node.step}
              </span>
            }
          />
        ),
      )}
    </ListBox>
  </div>
);
