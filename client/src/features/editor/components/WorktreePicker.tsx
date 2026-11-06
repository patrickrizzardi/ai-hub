import type { KeyboardEvent, ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import type { RowDot, WorktreeRow } from '../logic/worktrees';

/** The green pulse of an agent at work, or the amber of one waiting. */
export const EditorDot = ({
  dot,
  className,
}: {
  readonly dot: Exclude<RowDot, null>;
  readonly className?: string;
}): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'size-1.5 flex-none animate-pulse-dot rounded-round',
      dot === 'run' ? 'bg-ok' : 'bg-warn',
      className,
    )}
  />
);

const option =
  'grid cursor-pointer grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-control p-2 text-row leading-normal outline-none hover:bg-hover focus-visible:bg-hover max-[760px]:grid-cols-[16px_minmax(0,1fr)] max-[760px]:gap-x-2.5 max-[760px]:gap-y-0.5';
const optionStatus =
  'flex items-center gap-1.5 text-small whitespace-nowrap text-faint max-[760px]:col-start-2';

/**
 * The hub bar's worktree picker: a button naming the open worktree, and under it a listbox of the
 * project's worktrees, each with whose it is and what its agent is doing, then "New worktree from
 * <base>". Arrow keys move through the options (wrapping), Enter or Space picks one, and Escape,
 * Tab or a click outside closes it, focus back on the button.
 */
export const WorktreePicker = ({
  rows,
  open: current,
  base,
  onPick,
}: {
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly open: WorktreeRow;
  /** The branch "New worktree from" names. */
  readonly base: string;
  readonly onPick: (worktreeId: number) => void;
}): ReactElement => {
  const [expanded, setExpanded] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!expanded) {
      return undefined;
    }
    box.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    const outside = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || !box.current?.parentElement?.contains(event.target)) {
        setExpanded(false);
      }
    };
    document.addEventListener('pointerdown', outside);
    return (): void => {
      document.removeEventListener('pointerdown', outside);
    };
  }, [expanded]);

  const close = (): void => {
    setExpanded(false);
    button.current?.focus();
  };
  const pick = (worktreeId: number): void => {
    close();
    if (worktreeId !== current.worktree.id) {
      onPick(worktreeId);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      close();
      return;
    }
    const all = [...(box.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      all[(at + step + all.length) % all.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      (event.key === 'Home' ? all[0] : all.at(-1))?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      all[at]?.click();
    }
  };

  const trigger = (
    <button
      ref={button}
      type="button"
      aria-haspopup="listbox"
      aria-expanded={expanded}
      aria-label={`Worktree: ${current.name}`}
      onClick={() => setExpanded(!expanded)}
      className="box-border flex w-full cursor-pointer items-center gap-2 rounded-control bg-bg px-2.5 py-1.5 text-left text-ui leading-[1.3] text-fg ring-1 ring-line ring-inset hover:ring-line-strong focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-acc"
    >
      <span className="text-small text-faint">Worktree</span>
      <b className="min-w-0 flex-1 truncate font-mono text-label leading-[1.3] font-medium">
        {current.name}
      </b>
      <span aria-hidden="true" className="text-dim">
        ▾
      </span>
    </button>
  );

  return (
    <div className="relative max-[760px]:order-1 max-[760px]:basis-full">
      {expanded ? (
        trigger
      ) : (
        <Tooltip content="Every agent works in its own worktree. Switch here to see or edit an agent’s.">
          {trigger}
        </Tooltip>
      )}
      {expanded ? (
        <div
          ref={box}
          role="listbox"
          aria-label="Worktrees"
          onKeyDown={onKeyDown}
          className="absolute top-[calc(100%+4px)] left-0 z-[15] w-[min(580px,calc(100vw-24px))] rounded-control bg-surface-2 p-1 shadow-[0_16px_40px_rgb(0_0_0/0.6),0_0_0_1px_var(--color-line)]"
        >
          {rows.map((row) => {
            const on = row.worktree.id === current.worktree.id;
            return (
              <div
                key={row.worktree.id}
                role="option"
                tabIndex={-1}
                aria-selected={on}
                onClick={() => pick(row.worktree.id)}
                className={option}
              >
                <span aria-hidden="true" className="text-small text-acc">
                  {on ? '✓' : ''}
                </span>
                <span
                  className={cx(
                    'truncate font-mono text-label whitespace-nowrap',
                    on && 'text-acc',
                  )}
                >
                  {row.name}
                </span>
                <span className={optionStatus}>
                  {row.dot === null ? null : <EditorDot dot={row.dot} />}
                  {row.sub}
                </span>
              </div>
            );
          })}
          <div
            role="option"
            tabIndex={-1}
            aria-selected={false}
            aria-disabled="true"
            className={cx(
              option,
              'mt-1 cursor-not-allowed rounded-t-none border-t border-line hover:bg-transparent',
            )}
          >
            <span aria-hidden="true" className="text-small text-faint">
              +
            </span>
            <span className="text-row text-dim">New worktree from {base}</span>
            <span className={optionStatus}>not built yet: the hub has no worktrees of yours</span>
          </div>
        </div>
      ) : null}
    </div>
  );
};
