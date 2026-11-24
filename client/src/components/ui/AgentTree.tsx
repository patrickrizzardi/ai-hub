import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { AgentStatus } from './AgentStatus';
import { Badge } from './Badge';
import { Button } from './Button';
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
  /** What follows the step on a wide screen and is dropped on a phone: " · stays paused after Resume all". */
  readonly stepDetail?: string;
  /** "3:41". */
  readonly elapsed: string;
  /** Messages a held agent holds until Resume all; shown as a chip in place of the clock. */
  readonly waiting?: number;
  /** Paused on its own: its chip is grey and the row carries its own Resume. */
  readonly pausedOwn?: boolean;
  /**
   * An ancestor of a row the panel's filter keeps, shown only so the tree holds together: dimmed,
   * its name alone, still selectable.
   */
  readonly context?: boolean;
}

/**
 * The Resume of a row paused on its own (Pause all frame C). The row is an option of a listbox,
 * whose arrow keys and Enter already open the agent; this button is the pointer's shortcut to the
 * same Resume the agent's header carries, so it is left out of the tab order.
 */
const OwnResume = ({
  name,
  onResume,
}: {
  readonly name: string;
  readonly onResume: () => void;
}): ReactElement => (
  <Button
    variant="secondary"
    size="sm"
    tabIndex={-1}
    aria-label={`Resume ${name}`}
    onClick={(event) => {
      event.stopPropagation();
      onResume();
    }}
  >
    Resume
  </Button>
);

/**
 * The dispatch tree: every agent and the ones it dispatched, parent first, each with its status
 * and current step. A finished agent stays in the list, dimmed. It is a ListBox, so the arrow keys
 * move through it and Enter opens the highlighted agent. It takes the height its parent gives it.
 */
export const AgentTree = ({
  nodes,
  selectedId,
  onSelect,
  onResume,
}: {
  readonly nodes: ReadonlyArray<AgentNode>;
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
  /** Resumes a row paused on its own; the row's Resume button calls it. */
  readonly onResume: (id: string) => void;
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
                <span className="flex items-center gap-1.5">
                  <Badge
                    tone={node.pausedOwn === true ? 'neutral' : 'warn'}
                    size="sm"
                    mono
                    className="px-1.5 py-1"
                  >
                    {node.waiting} waiting
                  </Badge>
                  {node.pausedOwn === true ? (
                    <OwnResume name={node.name} onResume={() => onResume(node.id)} />
                  ) : null}
                </span>
              )
            }
            meta={
              <span className={cx('font-mono text-small', stepTones[node.status])}>
                {node.step}
                {node.stepDetail === undefined ? null : (
                  <span className="max-sm:hidden">{node.stepDetail}</span>
                )}
              </span>
            }
          />
        ),
      )}
    </ListBox>
  </div>
);
