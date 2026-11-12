import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { BudgetRow } from '../api/types';
import { overRows } from '../logic/budget';

export type Section = 'notes' | 'budget' | 'how';

const tabs: ReadonlyArray<{
  readonly section: Section;
  readonly label: string;
  readonly to: string;
}> = [
  { section: 'notes', label: 'Notes', to: '/notes' },
  { section: 'budget', label: 'Budget', to: '/notes/budget' },
  { section: 'how', label: 'How notes work', to: '/notes/how' },
];

const tabClass = (on: boolean): string =>
  cx(
    'inline-flex min-h-[26px] cursor-pointer items-center gap-1.5 rounded-chip border-0 px-[11px] py-1.5 text-label leading-none font-medium whitespace-nowrap max-[640px]:flex-1 max-[640px]:justify-center',
    on
      ? 'bg-hover text-fg shadow-[inset_0_0_0_1px_var(--color-line-strong)]'
      : 'bg-transparent text-dim hover:text-fg',
  );

/** The page's title bar: its tabs (each an address) and the one solid action, New note. */
export const NotesHeader = ({
  section,
  noteCount,
  budgetRows,
  canCreate,
  onTab,
  onNew,
}: {
  readonly section: Section;
  /** The live notes, beside the Notes tab; undefined while they load. */
  readonly noteCount: number | undefined;
  /** The overview's rows, for the "N over" on the Budget tab; none while they load. */
  readonly budgetRows: ReadonlyArray<BudgetRow> | undefined;
  readonly canCreate: boolean;
  readonly onTab: (to: string) => void;
  readonly onNew: () => void;
}): ReactElement => {
  const overCount = overRows(budgetRows ?? []).length;
  return (
    <div className="flex flex-none flex-wrap items-center gap-x-[18px] gap-y-2.5 border-b border-line bg-region px-[18px] py-2.5 max-[640px]:px-3.5">
      <h1 className="m-0 text-[16px] leading-[1.2] font-semibold text-fg">Notes</h1>
      <div
        role="tablist"
        aria-label="Notes sections"
        className="inline-flex gap-0.5 rounded-control bg-surface p-0.5 shadow-[inset_0_0_0_1px_var(--color-line)] max-[640px]:w-full"
      >
        {tabs.map((tab) => (
          <button
            key={tab.section}
            type="button"
            role="tab"
            aria-selected={section === tab.section}
            className={tabClass(section === tab.section)}
            onClick={() => onTab(tab.to)}
          >
            {tab.label}
            {tab.section === 'notes' && noteCount !== undefined ? (
              <em className="font-mono text-micro leading-none text-faint not-italic">
                {noteCount}
              </em>
            ) : null}
            {tab.section === 'budget' && overCount > 0 ? (
              <em className="rounded-chip bg-warn-soft px-1.5 py-[3px] font-mono text-micro leading-none font-medium text-warn not-italic">
                {overCount} over
              </em>
            ) : null}
          </button>
        ))}
      </div>
      <span className="flex-1" />
      {canCreate ? (
        <Button variant="primary" onClick={onNew}>
          <Icon name="plus" size={14} />
          New note
        </Button>
      ) : null}
    </div>
  );
};
