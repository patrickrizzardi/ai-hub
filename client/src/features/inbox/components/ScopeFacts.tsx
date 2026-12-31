import { plural } from '@/lib/words';
import type { ItemAgent } from '@shared/validation/ItemAgents';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import type { IconName } from '@/components/ui/Icon';
import { Icon } from '@/components/ui/Icon';
import { RoleChip } from '@/components/ui/RoleChip';
import { cx } from '@/lib/cx';

import type { ReachDiff } from '../logic/scope';
import { reachGroups } from '../logic/scope';
import { LINK_CLASS } from '@/components/ui/linkClass';

/*
 * The four facts of the scope strip (ScopeStrip.tsx), as the approved Inbox mockup draws them: a dim
 * label, a bold value with an icon, one plain sentence (dropped on a phone), and on an update a
 * "Changed" tag in words, a faint cyan wash and the old value struck through as "was ...".
 */

const ChangedTag = (): ReactElement => (
  <span className="rounded-[2px] border border-acc-hair px-[5px] py-0.5 text-micro leading-none font-medium text-acc">
    Changed
  </span>
);

/** One fact: its label, a "Changed" tag and wash when an update changes it, and its content. */
export const Fact = ({
  label,
  changed,
  children,
}: {
  readonly label: string;
  readonly changed: boolean;
  readonly children: ReactNode;
}): ReactElement => (
  <div
    role="group"
    aria-label={label}
    className={cx(
      'grid min-w-0 content-start gap-[7px] border-l border-line px-3.5 py-3 first:border-l-0',
      'max-[760px]:border-t max-[760px]:border-l-0 max-[760px]:first:border-t-0',
      changed && 'bg-acc-wash',
    )}
  >
    <div className="flex items-center justify-between gap-1.5 text-label text-dim">
      {label}
      {changed ? <ChangedTag /> : null}
    </div>
    {children}
  </div>
);

/** The fact's value: bold, with its icon. */
export const FactValue = ({
  icon,
  children,
}: {
  readonly icon: IconName;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="flex items-center gap-[7px] text-body font-semibold">
    <Icon name={icon} size={15} className="text-dim" />
    {children}
  </div>
);

/** The plain sentence under a value; a phone drops it, as the word and the "was" line say enough. */
export const FactSentence = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <p className="m-0 text-small leading-[1.45] text-dim max-[760px]:hidden">{children}</p>
);

/** What an update changed a fact from, struck through; `unchanged` says the fact stays. */
export const WasLine = ({
  was,
}: {
  /** The old value; null when the fact is not changed. Absent on a create, which has no old value. */
  readonly was: ReactNode | null;
}): ReactElement => (
  <p className="m-0 flex flex-wrap items-center gap-1.5 text-small text-dim">
    {was === null ? (
      'unchanged'
    ) : (
      <>
        was <s className="text-prose decoration-crit">{was}</s>
      </>
    )}
  </p>
);

/** A role, as the strip lists it: the Library's role chip, struck and red when it is the old value. */
export const RoleList = ({
  names,
  struck = false,
}: {
  readonly names: ReadonlyArray<string>;
  readonly struck?: boolean;
}): ReactElement =>
  struck ? (
    <span className="flex flex-wrap gap-1.5">
      {names.map((name) => (
        <span
          key={name}
          className="rounded-chip bg-crit-wash px-1.5 py-[3px] font-mono text-small font-medium text-crit line-through ring-1 ring-crit-edge ring-inset"
        >
          {name}
        </span>
      ))}
    </span>
  ) : (
    <span className="flex flex-wrap gap-1.5">
      {names.map((name) => (
        <RoleChip key={name} name={name} size="sm" />
      ))}
    </span>
  );

/** The most names a desktop strip lists before "+N more". */
export const NAMES_SHOWN = 8;

const nounOf = (count: number): string => plural(count, 'agent');

const linkButton = cx(
  LINK_CLASS,
  'justify-self-start rounded-control border-0 bg-transparent p-0 text-small',
);

/** "via engineer: A, B" lines for the agents reached, the first eight, then "+N more" opening the rest. */
const GroupedNames = ({
  reached,
  open,
  onOpen,
}: {
  readonly reached: ReadonlyArray<ItemAgent>;
  readonly open: boolean;
  readonly onOpen: () => void;
}): ReactElement => {
  let budget = open ? Number.POSITIVE_INFINITY : NAMES_SHOWN;
  const shown = reachGroups(reached).flatMap((group) => {
    const names = group.names.slice(0, budget);
    budget -= names.length;
    return names.length === 0 ? [] : [{ via: group.via, names }];
  });
  const more = open ? 0 : Math.max(reached.length - NAMES_SHOWN, 0);
  return (
    <div className="grid gap-1">
      {shown.map((group) => (
        <p key={group.via} className="m-0 text-small leading-[1.45] text-dim">
          <b className="font-medium text-prose">{group.via}:</b> {group.names.join(', ')}
        </p>
      ))}
      {more > 0 ? (
        <button type="button" onClick={onOpen} className={linkButton}>
          +{more} more
        </button>
      ) : null}
    </div>
  );
};

/** "Gain it (5): A, B": one side of an update's split. */
const DiffLine = ({
  word,
  agents,
}: {
  readonly word: string;
  readonly agents: ReadonlyArray<ItemAgent>;
}): ReactElement => (
  <p className="m-0 text-small leading-[1.45] text-dim">
    <b className="font-medium text-prose">
      {word} ({agents.length}):
    </b>{' '}
    {agents.length === 0 ? 'nobody' : agents.map((agent) => agent.name).join(', ')}
  </p>
);

/**
 * The Reaches fact: how many agents get the item, and who. A new or decided item lists the agents by
 * what brings them; an update splits them into those that gain it, lose it and keep it, so a move
 * that drops agents cannot hide behind a total. A phone shows counts, and "Show the N agents" opens
 * the names in place.
 */
export const ReachBody = ({
  after,
  before,
  diff,
}: {
  readonly after: ReadonlyArray<ItemAgent>;
  /** How many agents had it before; null when there is no before and after. */
  readonly before: number | null;
  /** The split of an update; null for a new or decided item. */
  readonly diff: ReachDiff | null;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const involved =
    diff === null ? after.length : diff.gains.length + diff.loses.length + diff.keeps.length;
  return (
    <>
      <div className="flex items-baseline gap-2 text-body font-semibold">
        <Icon name="users" size={15} className="self-center text-dim" />
        {nounOf(after.length)}
        {before === null ? null : (
          <span className="text-small font-normal text-dim">was {before}</span>
        )}
      </div>
      {after.length === 0 && (diff === null || involved === 0) ? (
        <p className="m-0 text-small text-dim">Nobody gets it yet.</p>
      ) : (
        <>
          {diff === null || open ? null : (
            <p className="m-0 hidden text-small text-dim max-[760px]:block">
              Gain it ({diff.gains.length}) · Lose it ({diff.loses.length}) · Keep it (
              {diff.keeps.length})
            </p>
          )}
          <div className={cx('grid gap-1', !open && 'max-[760px]:hidden')}>
            {diff === null ? (
              <GroupedNames reached={after} open={open} onOpen={() => setOpen(true)} />
            ) : (
              <>
                <DiffLine word="Gain it" agents={diff.gains} />
                <DiffLine word="Lose it" agents={diff.loses} />
                <DiffLine word="Keep it" agents={diff.keeps} />
              </>
            )}
          </div>
          {open ? null : (
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="hidden min-h-11 rounded-control border-0 bg-surface-2 px-3 text-ui font-medium text-fg ring-1 ring-line ring-inset max-[760px]:block"
            >
              Show the {nounOf(involved)}
            </button>
          )}
        </>
      )}
    </>
  );
};
