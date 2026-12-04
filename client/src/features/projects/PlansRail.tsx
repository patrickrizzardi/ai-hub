import { taskStatuses } from '@shared/validation/Board';
import type { ReactElement } from 'react';

import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

import { statusStyle } from '../board/components/Atoms';
import type { RailEntry, RailTone } from './planRail';

const toneText: Record<RailTone, string> = {
  run: 'text-acc-2',
  need: 'text-warn',
  wait: 'text-dim',
  done: 'text-ok',
};

/** The bar under a plan's name: one segment per status, as wide as the cards in it. */
const StatusBar = ({ entry }: { readonly entry: RailEntry }): ReactElement => (
  <span aria-hidden="true" className="flex h-1 gap-px overflow-hidden rounded-chip bg-surface-3">
    {taskStatuses.map((status) => {
      const count = entry.cards.filter((card) => card.status === status).length;
      return count === 0 ? null : (
        <i
          key={status}
          className="block bg-(--c)"
          style={{ ...statusStyle(status), flex: count }}
        />
      );
    })}
  </span>
);

const Entry = ({
  entry,
  picked,
  onPick,
}: {
  readonly entry: RailEntry;
  readonly picked: boolean;
  readonly onPick: () => void;
}): ReactElement => (
  <li className="flex-none">
    <button
      type="button"
      aria-pressed={picked}
      onClick={onPick}
      className={cx(
        'flex w-[220px] flex-col gap-[7px] rounded-control border px-[11px] py-2.5 text-left text-fg @min-[1000px]/overview:w-full',
        picked
          ? 'border-acc-edge bg-hover'
          : 'border-transparent bg-transparent hover:bg-surface-2',
      )}
    >
      <span className="flex min-w-0 justify-between gap-2 text-ui font-medium">
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        {entry.pick.kind === 'plan' ? (
          <span className="font-mono text-micro leading-[1.6] font-normal whitespace-nowrap text-dim">
            plan #{entry.pick.id}
          </span>
        ) : null}
        <span className="font-mono text-small font-normal whitespace-nowrap text-dim">
          {entry.progress.done}/{entry.progress.total}
          <span className="sr-only"> cards done</span>
        </span>
      </span>
      <StatusBar entry={entry} />
      <span className={cx('truncate text-small', toneText[entry.tone])}>{entry.state}</span>
    </button>
  </li>
);

/**
 * The Overview's left rail: the project's plans, each with its done and total cards, a bar of where
 * its cards stand and one line saying who is working, what needs you, or that nothing has started.
 * All plans is first, the cards in no plan last. Picking one narrows the board beside it. In an Overview
 * 1000 px wide or more it is a column; narrower, a row above the board that scrolls sideways.
 */
export const PlansRail = ({
  entries,
  pickedKey,
  onPick,
}: {
  /** Undefined while the board is on its way. */
  readonly entries: ReadonlyArray<RailEntry> | undefined;
  readonly pickedKey: string;
  readonly onPick: (entry: RailEntry) => void;
}): ReactElement => (
  <aside
    aria-label="Plans"
    className="flex flex-none flex-col gap-1.5 border-b border-line-solid bg-rail px-3 py-3.5 @min-[1000px]/overview:w-[260px] @min-[1000px]/overview:border-r @min-[1000px]/overview:border-b-0"
  >
    <h2 className="mx-1 mb-1 text-micro font-semibold tracking-[0.06em] text-dim uppercase">
      Plans
    </h2>
    {entries === undefined ? (
      <Spinner className="m-auto" label="Loading the plans" />
    ) : (
      <ul className="m-0 flex list-none gap-1.5 overflow-x-auto p-0 @min-[1000px]/overview:flex-col @min-[1000px]/overview:overflow-x-visible @min-[1000px]/overview:overflow-y-auto">
        {entries.map((entry) => (
          <Entry
            key={entry.key}
            entry={entry}
            picked={entry.key === pickedKey}
            onPick={() => onPick(entry)}
          />
        ))}
      </ul>
    )}
  </aside>
);
