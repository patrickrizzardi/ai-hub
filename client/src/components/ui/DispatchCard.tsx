import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { AgentStatus } from './AgentStatus';
import { AgentStatusMark, stepTones } from './AgentStatus';
import { Icon } from './Icon';
import { Tooltip } from './Tooltip';

interface DispatchCardProps {
  /** The agent that was dispatched: "executor". */
  readonly agent: string;
  /** What it was asked to do. */
  readonly task: string;
  readonly status: AgentStatus;
  /** Its current step, such as "▸ Running bun test client/state". */
  readonly step: string;
  /** How long it has run: "3:41". */
  readonly elapsed: string;
  readonly steps?: number;
  readonly subAgents?: number;
  /** What it has cost so far, as shown: "$1.42". */
  readonly cost: string;
  /** Its context fill, as shown: "62% · 124k / 200k". Left out until its first response. */
  readonly context?: string;
  /** This agent's stream is the one open in the pane. */
  readonly selected?: boolean;
  readonly onSelect: () => void;
}

/**
 * A dispatch, live in the chat where it happened: agent, task, current step, counts, context and
 * cost. It
 * stays where it was placed and updates in place; clicking it opens that agent's stream.
 */
export const DispatchCard = ({
  agent,
  task,
  status,
  step,
  elapsed,
  steps,
  subAgents,
  cost,
  context,
  selected = false,
  onSelect,
}: DispatchCardProps): ReactElement => (
  <button
    type="button"
    aria-pressed={selected}
    onClick={onSelect}
    className={cx(
      'grid w-full min-w-0 gap-1.5 rounded-control border-0 bg-bg px-3 py-2.5 text-left ring-1 ring-inset',
      selected ? 'ring-acc-edge' : 'ring-line hover:ring-line-strong',
    )}
  >
    <span className="flex min-w-0 items-center gap-2 text-row">
      <AgentStatusMark status={status} />
      <span className="flex-none text-label text-faint">Dispatched</span>
      <b className="flex-none font-semibold">{agent}</b>
      <span className="min-w-0 flex-1 truncate text-dim">{task}</span>
      <span className="flex-none font-mono text-small text-dim">{elapsed}</span>
    </span>
    <Tooltip content="What the agent is doing right now, or how it ended.">
      <span className={cx('truncate pl-5 font-mono text-label leading-[1.3]', stepTones[status])}>
        {step}
      </span>
    </Tooltip>
    <span className="flex flex-wrap items-center gap-x-3.5 gap-y-1 pl-5 font-mono text-small leading-none text-faint">
      {steps === undefined ? null : (
        <Tooltip content="Tool calls the agent has made so far.">
          <span>{steps} steps</span>
        </Tooltip>
      )}
      {subAgents === undefined || subAgents === 0 ? null : (
        <Tooltip content="Agents below this one in the tree, at any depth.">
          <span>{subAgents} sub-agents</span>
        </Tooltip>
      )}
      {context === undefined ? null : (
        <Tooltip content="How full this agent's context is after its latest response: tokens in use of its model's window.">
          <span>ctx {context}</span>
        </Tooltip>
      )}
      <Tooltip content="What this agent and everything below it have cost so far.">
        <span>{cost}</span>
      </Tooltip>
      <Tooltip content="Opens this agent's stream in the pane on the right.">
        <span className="ml-auto flex items-center gap-1 font-sans text-dim">
          View
          <Icon name="chevron" size={14} className="text-faint" />
        </span>
      </Tooltip>
    </span>
  </button>
);
