import type { TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { Agent, Project } from '../../library/api/types';
import { cardNumber, closedNewestFirst } from '../logic/model';
import { dateTimeLabel } from '../logic/time';
import { Hint, StatusDot, StatusPill } from './Atoms';
import type { BoardData } from './BoardContext';
import { SelectField, TextField } from './Controls';

const Toggle = ({
  status,
  label,
  on,
  onToggle,
}: {
  readonly status: 'done' | 'cancelled';
  readonly label: string;
  readonly on: boolean;
  readonly onToggle: () => void;
}): ReactElement => (
  <button
    type="button"
    aria-pressed={on}
    onClick={onToggle}
    className={cx(
      'inline-flex items-center gap-1.5 rounded-chip bg-surface-2 px-[9px] py-[5px] text-small leading-none ring-1 ring-line ring-inset',
      on ? 'text-fg ring-line-strong' : 'text-dim',
    )}
  >
    <StatusDot status={status} />
    {label}
  </button>
);

/** Done and cancelled cards, newest first: search them, narrow by status, plan or agent, and open one. */
export const ClosedList = ({
  data,
  agents,
  projects,
  onOpen,
  onBack,
}: {
  readonly data: BoardData;
  readonly agents: ReadonlyArray<Agent>;
  readonly projects: ReadonlyArray<Project>;
  readonly onOpen: (id: number) => void;
  readonly onBack: () => void;
}): ReactElement => {
  const [search, setSearch] = useState('');
  const [showDone, setShowDone] = useState(true);
  const [showCancelled, setShowCancelled] = useState(true);
  const [planId, setPlanId] = useState('');
  const [agentId, setAgentId] = useState('');
  const closed = closedNewestFirst(data.tasks);
  const shown = closed.filter(
    (task) =>
      (task.status === 'done' ? showDone : showCancelled) &&
      task.title.toLowerCase().includes(search.trim().toLowerCase()) &&
      (planId === '' || String(task.planId) === planId) &&
      (agentId === '' || String(task.assignedAgentId) === agentId),
  );
  const where = (task: TaskView): string =>
    data.plans.find((plan) => plan.id === task.planId)?.title ??
    projects.find((project) => project.id === task.projectId)?.name ??
    'No project';
  return (
    <div className="grid content-start gap-3.5">
      <div className="flex items-center justify-between gap-2 text-small text-faint">
        <span>Closed cards · {closed.length}</span>
        <button
          type="button"
          aria-label="Back to the card"
          onClick={onBack}
          className="grid place-items-center rounded-control p-1 hover:text-fg"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <h3 className="m-0 text-[17px] font-semibold">Done and cancelled</h3>
      <div className="relative">
        <Icon
          name="search"
          size={14}
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint"
        />
        <TextField
          aria-label="Search closed cards"
          placeholder="Search closed cards"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="pl-8"
        />
      </div>
      <div className="flex flex-wrap items-center gap-[5px]">
        <Toggle status="done" label="Done" on={showDone} onToggle={() => setShowDone(!showDone)} />
        <Toggle
          status="cancelled"
          label="Cancelled"
          on={showCancelled}
          onToggle={() => setShowCancelled(!showCancelled)}
        />
        <SelectField
          aria-label="Plan"
          value={planId}
          onChange={(event) => setPlanId(event.target.value)}
          className="w-auto"
        >
          <option value="">Any plan</option>
          {data.plans.map((plan) => (
            <option key={plan.id} value={plan.id}>
              {plan.title}
            </option>
          ))}
        </SelectField>
        <SelectField
          aria-label="Agent"
          value={agentId}
          onChange={(event) => setAgentId(event.target.value)}
          className="w-auto"
        >
          <option value="">Any agent</option>
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </SelectField>
      </div>
      <ul className="m-0 grid list-none gap-1 p-0">
        {shown.map((task) => (
          <li key={task.id}>
            <button
              type="button"
              onClick={() => onOpen(task.id)}
              className="grid w-full grid-cols-[auto_minmax(0,1fr)] items-start gap-[9px] rounded-control bg-surface-2 px-2.5 py-[9px] text-left hover:bg-hover"
            >
              <StatusPill status={task.status} />
              <span className="grid min-w-0 gap-[3px]">
                <b
                  className={cx(
                    'text-label font-medium',
                    task.status === 'cancelled' && 'text-dim line-through',
                  )}
                >
                  {task.title}
                </b>
                <small className="text-micro text-faint">
                  {cardNumber(task.id)} · {where(task)} · {task.assignedAgent?.name ?? 'Unassigned'}{' '}
                  · {dateTimeLabel(task.statusChangedAt)}
                </small>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length === 0 ? <Hint>No closed card matches.</Hint> : null}
      <Hint>Newest first. A row opens the full card, and Reopen sends it back to Backlog.</Hint>
    </div>
  );
};
