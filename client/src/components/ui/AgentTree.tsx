import { plural } from '@/lib/words';
import type { ReactElement, ReactNode } from 'react';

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
  /** What follows the step on a wide screen and is dropped on a phone: " · Resume all releases it". */
  readonly stepDetail?: string;
  /** "3:41". */
  readonly elapsed: string;
  /** Messages a held agent holds until Resume all; shown as a chip in place of the clock. */
  readonly waiting?: number;
  /** Held by an agent's own pause or stop (not yours): its chip is grey, and its lead or Resume all releases it. */
  readonly agentHold?: boolean;
  /**
   * An ancestor of a row the panel's filter keeps, shown only so the tree holds together: dimmed,
   * its name alone, still selectable.
   */
  readonly context?: boolean;
  /** The observer the strip has selected or previewed, when it watches this row's agent: the row is marked and washed. */
  readonly watchedBy?: string;
  /** How many suggestions observers have sent this session: a neutral chip beside its clock. */
  readonly suggestions?: number;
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
 * What a row shows at its right: its clock, or the chip of the messages it holds, with the row's
 * controls. A row with controls swaps its clock for them on hover and while it is selected; a
 * phone has no hover, so it shows the clock and the controls side by side.
 */
const trailingOf = (
  node: AgentNode,
  selected: boolean,
  onResume: (id: string) => void,
  controls: ReactNode,
): ReactNode => {
  const hasControls = controls !== null && controls !== undefined;
  if (node.waiting === undefined) {
    if (!hasControls) return node.elapsed;
    return (
      <span className="relative grid justify-items-end max-sm:flex max-sm:items-center max-sm:gap-1">
        <span
          className={cx(
            'col-start-1 row-start-1',
            selected ? 'invisible' : 'group-hover/row:invisible',
            'max-sm:visible',
          )}
        >
          {node.elapsed}
        </span>
        <span
          className={cx(
            'col-start-1 row-start-1 flex items-center',
            selected ? '' : 'invisible group-hover/row:visible max-sm:visible',
          )}
        >
          {controls}
        </span>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5">
      <Badge
        tone={node.agentHold === true ? 'neutral' : 'warn'}
        size="sm"
        mono
        className="px-1.5 py-1"
      >
        {node.waiting} waiting
      </Badge>
      {hasControls ? controls : null}
      {!hasControls && node.agentHold === true ? (
        <OwnResume name={node.name} onResume={() => onResume(node.id)} />
      ) : null}
    </span>
  );
};

/** A neutral chip with the suggestions observers sent this agent; it never uses the watch diamond. */
const SuggestionChip = ({ count }: { readonly count: number }): ReactElement => (
  <span className="rounded-chip border border-line-strong bg-surface-3 px-1.5 py-px text-micro whitespace-nowrap text-[color:var(--color-prose)]">
    {plural(count, 'suggestion')}
  </span>
);

/** The row's right side: its suggestion chip, when it has one, before its clock or controls. */
const withChip = (node: AgentNode, trailing: ReactNode): ReactNode =>
  node.suggestions === undefined ? (
    trailing
  ) : (
    <span className="flex items-center gap-1.5">
      <SuggestionChip count={node.suggestions} />
      {trailing}
    </span>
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
  controlsOf,
}: {
  readonly nodes: ReadonlyArray<AgentNode>;
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
  /** Resumes a row paused on its own; the row's Resume button calls it. */
  readonly onResume: (id: string) => void;
  /**
   * The row's own controls, or null for a row with none. At rest the row shows its clock; on hover, or
   * selected, the controls replace it. A held row's controls stay in place of its Resume.
   */
  readonly controlsOf?: (node: AgentNode) => ReactNode;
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
            watchedBy={node.watchedBy}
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
            watchedBy={node.watchedBy}
            trailing={withChip(
              node,
              trailingOf(node, node.id === selectedId, onResume, controlsOf?.(node)),
            )}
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
