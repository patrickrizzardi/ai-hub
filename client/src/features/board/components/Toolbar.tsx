import type { TaskView } from '@shared/validation/Board';
import { taskStatuses } from '@shared/validation/Board';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { cx } from '@/lib/cx';
import { isWaiting } from '@/lib/cards';

import { cardNumber, isListedPlan, planProgress } from '../logic/model';
import type { BoardData } from './BoardContext';
import { AgentMark, statusStyle } from './Atoms';
import { BoardIcon } from './BoardIcon';

export interface AgentChip {
  readonly id: number;
  readonly name: string;
}

/** The agents that have cards on this board, by name. */
export const agentsOn = (tasks: ReadonlyArray<TaskView>): Array<AgentChip> => {
  const seen = new Map<number, AgentChip>();
  for (const task of tasks) {
    if (task.assignedAgent !== null && !seen.has(task.assignedAgent.id)) {
      seen.set(task.assignedAgent.id, task.assignedAgent);
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
};

/** The dot on an agent's chip: red when one of its cards is blocked, cyan when it has work going, faint otherwise. */
const chipDot = (tasks: ReadonlyArray<TaskView>, agentId: number): string => {
  const own = tasks.filter((task) => task.assignedAgentId === agentId);
  if (own.some((task) => task.status === 'blocked')) {
    return 'var(--color-st-blocked)';
  }
  return own.some((task) => task.status === 'inProgress')
    ? 'var(--color-acc)'
    : 'var(--color-faint)';
};

/** Agent filter chips, and the switch between every link and only the open card's. */
export const AgentFilter = ({
  tasks,
  agentId,
  onAgent,
  linksMode,
  onLinksMode,
}: {
  readonly tasks: ReadonlyArray<TaskView>;
  readonly agentId: number | null;
  readonly onAgent: (id: number | null) => void;
  readonly linksMode: 'all' | 'sel';
  readonly onLinksMode: (mode: 'all' | 'sel') => void;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-2.5" role="group" aria-label="Filter and links">
    <span className="font-mono text-[10.5px] leading-none font-medium tracking-[0.09em] text-faint uppercase">
      Agents
    </span>
    {agentsOn(tasks).map((agent) => (
      <button
        key={agent.id}
        type="button"
        aria-pressed={agentId === agent.id}
        onClick={() => onAgent(agentId === agent.id ? null : agent.id)}
        className={cx(
          'inline-flex items-center gap-1.5 rounded-[14px] py-[3px] pr-[9px] pl-[3px] text-small leading-none ring-1 ring-inset',
          agentId === agent.id
            ? 'bg-acc-soft text-fg ring-[color-mix(in_srgb,var(--color-acc)_50%,transparent)]'
            : 'bg-surface text-dim ring-line',
        )}
      >
        <AgentMark name={agent.name} hideName />
        {agent.name}
        <span
          aria-hidden="true"
          className="size-[7px] rounded-round"
          style={{ background: chipDot(tasks, agent.id) }}
        />
      </button>
    ))}
    {agentId === null ? null : (
      <Button size="sm" variant="ghost" onClick={() => onAgent(null)}>
        Clear
      </Button>
    )}
    <span className="flex-1" />
    <span className="inline-flex items-center gap-1.5 text-meta text-faint">
      <i aria-hidden="true" className="block h-0 w-5 border-t-2 border-warn" />
      waits on
    </span>
    <span className="font-mono text-[10.5px] leading-none font-medium tracking-[0.09em] text-faint uppercase">
      Links
    </span>
    <SegmentedControl
      aria-label="Links"
      value={linksMode}
      onValueChange={onLinksMode}
      segments={[
        { value: 'all', label: 'All' },
        { value: 'sel', label: 'Selected card' },
      ]}
    />
  </div>
);

/**
 * One bar per plan that is not cancelled: how many of its cards are done out of those that count
 * (cancelled cards do not), and where the rest stand. Nothing when the board has no such plans. The plans wrap onto another row
 * rather than squeeze below a readable width, so the strip fits the project page's narrow column.
 */
export const PlanStrip = ({ data }: { readonly data: BoardData }): ReactElement | null => {
  const listed = data.plans.filter(isListedPlan);
  if (listed.length === 0) {
    return null;
  }
  const progress = planProgress(listed, data.tasks);
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Plans">
      <div className="grid flex-[0_0_92px] content-center rounded-control bg-surface px-2.5 py-2 text-small text-dim ring-1 ring-line-strong ring-inset">
        All plans
      </div>
      {progress.map(({ plan, cards, done, total }) => (
        <div
          key={plan.id}
          role="group"
          aria-label={plan.title}
          className="grid min-w-0 flex-[1_1_180px] gap-1.5 rounded-control bg-surface px-2.5 py-2 ring-1 ring-line-strong ring-inset"
        >
          <div className="flex min-w-0 justify-between gap-2 text-label font-medium">
            <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
              {plan.title}
            </span>
            <span className="font-mono text-meta leading-[1.4] whitespace-nowrap text-faint">
              {done}/{total} done
            </span>
          </div>
          <div
            className="flex h-[5px] gap-px overflow-hidden rounded-[2px] bg-hover"
            aria-hidden="true"
          >
            {taskStatuses.map((status) => {
              const count = cards.filter((card) => card.status === status).length;
              return count === 0 ? null : (
                <i
                  key={status}
                  className="block bg-(--c)"
                  style={{ ...statusStyle(status), flex: count }}
                />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
};

/** The amber strip over the board while cards wait on Patrick: how many, the first's ask, and a way in. */
export const AttentionBanner = ({
  tasks,
  selectedId,
  compact,
  onOpen,
}: {
  readonly tasks: ReadonlyArray<TaskView>;
  readonly selectedId: number | null;
  readonly compact: boolean;
  readonly onOpen: (id: number) => void;
}): ReactElement | null => {
  const waiting = tasks.filter(isWaiting);
  const [first] = waiting;
  if (first === undefined) {
    return null;
  }
  const target = waiting.find((task) => task.id !== selectedId) ?? first;
  const open = waiting.some((task) => task.id === selectedId);
  return (
    <div className="flex items-center gap-2.5 rounded-control bg-warn-soft px-3 py-[9px] text-label shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-warn)_35%,transparent)]">
      <BoardIcon name="hand" size={15} className="shrink-0 text-warn" />
      <span className="min-w-0">
        <b className="font-semibold text-warn">{waiting.length} waiting on you.</b>{' '}
        {compact
          ? `${cardNumber(first.id)} ${first.blockedReason}`
          : waiting
              .map((task) => `${cardNumber(task.id)} ${task.title}: ${task.blockedReason}`)
              .join(' · ')}
      </span>
      <button
        type="button"
        onClick={() => onOpen(target.id)}
        className="ml-auto rounded-[2px] bg-hover px-[9px] py-1 text-small font-medium whitespace-nowrap text-fg"
      >
        {waiting.length > 1 && open ? 'Next' : 'Review'}
      </button>
    </div>
  );
};
