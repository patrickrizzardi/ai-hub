import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { cx } from '@/lib/cx';

import type { Agent } from '../../library/api/types';
import type { BudgetRow, Note } from '../api/types';
import type { ProjectChoice } from '../logic/budget';
import { carsOf, hasBudget, isOver, stripScale } from '../logic/budget';
import type { Names } from '../logic/names';
import { BudgetStrip } from './BudgetStrip';
import { CleanupSlot } from './CleanupSlot';

const NO_PROJECT = 'none';

const keyOf = (projectId: number | null): string =>
  projectId === null ? NO_PROJECT : String(projectId);

const budgetWords = (choice: ProjectChoice): string => {
  if (!hasBudget(choice.budgetTokens)) {
    return 'no budget';
  }
  return `budget ${choice.budgetTokens.toLocaleString('en-US')}${choice.budgetSource === 'project' ? ' (override)' : ''}`;
};

const legend: ReadonlyArray<{ readonly label: string; readonly swatch: string }> = [
  { label: 'Every agent', swatch: 'h-2 w-3 bg-car-all' },
  { label: 'Shared by role', swatch: 'h-2 w-3 bg-car-role' },
  { label: 'Its own', swatch: 'h-2 w-3 bg-car-own' },
  { label: 'Past the budget', swatch: 'h-2 w-3 bg-warn' },
  { label: 'Budget', swatch: 'h-3 w-0.5 bg-fg' },
];

/** The rows' grid: name, strip, use, state; two columns when the card is narrow. */
const rowGrid =
  'grid grid-cols-[minmax(150px,210px)_minmax(0,1fr)_120px_210px] items-center gap-x-[18px] gap-y-2.5 border-b border-line px-3.5 py-3.5 text-ui @max-[900px]:grid-cols-[minmax(0,1fr)_auto] @max-[900px]:gap-x-3';

/** What the state cell says: the room left, an amber overage, or that nothing limits it. */
const State = ({
  row,
  names,
}: {
  readonly row: BudgetRow;
  readonly names: Names;
}): ReactElement => {
  if (!hasBudget(row.budgetTokens)) {
    return <span className="text-label text-dim">No limit</span>;
  }
  if (isOver(row)) {
    return (
      <>
        <span className="inline-flex items-center gap-1.5 text-label font-medium text-warn">
          <Icon name="warn" size={14} />
          Over by {row.usedTokens - row.budgetTokens}
        </span>
        <CleanupSlot row={row} names={names} />
      </>
    );
  }
  // unmeasured notes add nothing yet, so the use is a floor and the room an upper bound
  return (
    <span className="text-label text-dim">
      {row.unmeasuredNotes > 0 ? 'up to ' : ''}
      {row.budgetTokens - row.usedTokens} left
    </span>
  );
};

const seeThem = (row: BudgetRow): string =>
  `/notes?agent=${row.agentId}&mode=receives&project=${keyOf(row.projectId)}`;

/**
 * The Use by agent card (docs/mockups/notes.html): a project select, a key, and one row per agent
 * with its strip, its use against the budget and its state, the highest use first. `rows` are the
 * overview's rows of the chosen project. Over rows have an amber wash. A note that is not yet
 * measured is said so on its row and drawn as a stub on the strip, never counted as 0.
 */
export const UseByAgent = ({
  choices,
  chosen,
  onChoose,
  rows,
  notes,
  agents,
  names,
}: {
  readonly choices: ReadonlyArray<ProjectChoice>;
  readonly chosen: ProjectChoice;
  readonly onChoose: (projectId: number | null) => void;
  readonly rows: ReadonlyArray<BudgetRow>;
  readonly notes: ReadonlyArray<Note>;
  readonly agents: ReadonlyArray<Agent>;
  readonly names: Names;
}): ReactElement => {
  const sorted = [...rows].sort((a, b) => b.usedTokens - a.usedTokens || a.agentId - b.agentId);
  const scale = stripScale(chosen.budgetTokens, sorted[0]?.usedTokens ?? 0);
  const options: Array<SelectOption> = choices.map((choice) => ({
    value: keyOf(choice.projectId),
    label: `${choice.projectId === null ? 'No project' : names.project(choice.projectId)} · ${budgetWords(choice)}`,
  }));
  const projectName = chosen.projectId === null ? 'no project' : names.project(chosen.projectId);
  return (
    <section className="@container rounded-control border border-line bg-region">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5 border-b border-line px-3.5 py-3">
        <h2 className="m-0 text-[14px] leading-[1.3] font-semibold text-fg">Use by agent</h2>
        <span className="flex-1" />
        <div className="min-w-[240px] max-[640px]:w-full">
          <Select
            aria-label="Project"
            options={options}
            value={keyOf(chosen.projectId)}
            onValueChange={(value) => onChoose(value === NO_PROJECT ? null : Number(value))}
          />
        </div>
        <p className="m-0 basis-full text-ui leading-normal text-dim">
          Each car is one always-on note, as long as its title and Read when line. The white line is
          the budget; cars past it are amber.
        </p>
      </div>
      <div className="px-3.5 pt-3.5 pb-1">
        <ul className="m-0 flex list-none flex-wrap gap-x-3.5 gap-y-1.5 p-0 text-label text-dim">
          {legend.map((item) => (
            <li key={item.label} className="flex items-center gap-1.5">
              <i className={cx('inline-block rounded-[1px]', item.swatch)} />
              {item.label}
            </li>
          ))}
        </ul>
      </div>
      <div role="table" aria-label={`Always-on use by agent, ${projectName}`}>
        <div role="row" className={cx(rowGrid, 'py-2 text-label text-dim @max-[900px]:hidden')}>
          <span role="columnheader">Agent</span>
          <span role="columnheader">Always-on notes it loads</span>
          <span role="columnheader" className="text-right">
            Used / budget
          </span>
          <span role="columnheader" className="text-right">
            State
          </span>
        </div>
        {sorted.map((row) => {
          const agent = agents.find((one) => one.id === row.agentId);
          const name = names.agent(row.agentId);
          const cars =
            agent === undefined ? [] : carsOf(notes, agent, row.projectId, row.budgetTokens);
          return (
            <div
              key={row.agentId}
              role="row"
              aria-label={name}
              className={cx(rowGrid, isOver(row) && 'bg-warn-wash')}
            >
              <span
                role="cell"
                className="min-w-0 @max-[900px]:col-start-1 @max-[900px]:row-start-1"
              >
                <b className="block font-medium">{name}</b>
                <small className="text-label text-dim">
                  {row.alwaysOnNotes} always-on {row.alwaysOnNotes === 1 ? 'note' : 'notes'} ·{' '}
                  <Link to={seeThem(row)} className="text-acc hover:text-acc-2">
                    see them
                  </Link>
                </small>
              </span>
              <span
                role="cell"
                className="min-w-0 @max-[900px]:col-span-full @max-[900px]:row-start-2"
              >
                <BudgetStrip
                  cars={cars}
                  budgetTokens={row.budgetTokens}
                  usedTokens={row.usedTokens}
                  scale={scale}
                  names={names}
                />
              </span>
              <span
                role="cell"
                className="text-right font-mono text-ui text-prose @max-[900px]:col-start-2 @max-[900px]:row-start-1"
              >
                {hasBudget(row.budgetTokens)
                  ? `${row.usedTokens} / ${row.budgetTokens}`
                  : row.usedTokens}
                <small className="block font-sans text-label text-dim">
                  {hasBudget(row.budgetTokens)
                    ? `${Math.round((row.usedTokens / row.budgetTokens) * 100)}%`
                    : 'tokens'}
                </small>
                {row.unmeasuredNotes === 0 ? null : (
                  <small className="block font-sans text-label text-dim">
                    {row.unmeasuredNotes} not yet measured
                  </small>
                )}
              </span>
              <span
                role="cell"
                className="flex flex-wrap items-center justify-end gap-1.5 @max-[900px]:col-span-full @max-[900px]:row-start-3 @max-[900px]:justify-start"
              >
                <State row={row} names={names} />
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
};
