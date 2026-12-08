import type { KeyboardEvent, ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/TextInput';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import { useViewportFit } from '@/lib/useViewportFit';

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

// the mockup's .ed-opt: 8px around lines of 1.5, which each part keeps over its own type size's
// leading of 1 (*:leading-normal)
const optionLayout =
  'grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-control p-2 text-row leading-normal outline-none *:leading-normal max-[760px]:grid-cols-[16px_minmax(0,1fr)] max-[760px]:gap-x-2.5 max-[760px]:gap-y-0.5';
const option = cx(optionLayout, 'cursor-pointer hover:bg-hover focus-visible:bg-hover');
const optionStatus =
  'flex items-center gap-1.5 text-small whitespace-nowrap text-faint max-[760px]:col-start-2';

/**
 * The hub bar's worktree picker: a button naming the open worktree, and under it a listbox of the
 * project's worktrees, yours first, each with whose it is and what its agent is doing, then three
 * ways to make one of yours: from <base> (the first worktree's), from the default branch, and from a
 * branch typed into a field under the listbox (Enter or its button; nothing is made from an empty
 * one), and, when the open one is yours, its removal. The field is a form, not an option: an
 * option's children are presentational to a screen reader, so a field inside one is not reachable.
 * Arrow keys move through the options, the field and the buttons (wrapping), Enter or Space picks
 * an option, and Escape, Tab or a click outside closes it. Escape, Tab and any pick put focus back
 * on the button; a click outside leaves it where the click went.
 */
export const WorktreePicker = ({
  rows,
  open: current,
  base,
  creating,
  onPick,
  onNew,
  onRemove,
}: {
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly open: WorktreeRow;
  /** The branch the first "New worktree from" names; null when that is the default branch itself. */
  readonly base: string | null;
  /** A new worktree of yours is being made: "New worktree" waits for it. */
  readonly creating: boolean;
  readonly onPick: (worktreeId: number) => void;
  /** Makes a worktree of yours from `from`; null is the project's default branch. */
  readonly onNew: (from: string | null) => void;
  /** Asks to remove the open worktree, which is yours. */
  readonly onRemove: () => void;
}): ReactElement => {
  const [expanded, setExpanded] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const boxPlacement = useViewportFit(picker, box, expanded);
  const refocusButton = useRef(false);
  const [custom, setCustom] = useState('');
  const customBase = custom.trim();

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

  // the button is mounted again as the picker closes (it is wrapped in its Tooltip only while
  // closed), so focus goes to the new one after the render, not to the one about to be removed
  useEffect(() => {
    if (!expanded && refocusButton.current) {
      refocusButton.current = false;
      button.current?.focus();
    }
  }, [expanded]);

  const close = (): void => {
    refocusButton.current = true;
    setExpanded(false);
  };
  const pick = (worktreeId: number): void => {
    close();
    if (worktreeId !== current.worktree.id) {
      onPick(worktreeId);
    }
  };

  const makeFrom = (from: string | null): void => {
    if (!creating) {
      close();
      onNew(from);
    }
  };
  // the text stays after a refusal, so a mistyped name is corrected rather than typed again
  const makeFromTyped = (): void => {
    if (customBase !== '') {
      makeFrom(customBase);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      close();
      return;
    }
    // the stops: every option, the typed-branch field and the buttons that can be pressed
    const stops = [
      ...(box.current?.querySelectorAll<HTMLElement>(
        '[role="option"], input:not(:disabled), button:not(:disabled)',
      ) ?? []),
    ];
    const focused = document.activeElement;
    const at = stops.findIndex((stop) => stop === focused);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      stops[(at + step + stops.length) % stops.length]?.focus();
      return;
    }
    // the field and the buttons keep their own typing, Home, End, Enter and Space
    if (!(focused instanceof HTMLElement) || focused.getAttribute('role') !== 'option') {
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      (event.key === 'Home' ? stops[0] : stops.at(-1))?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      focused.click();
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
    <div
      ref={picker}
      className="relative max-w-[320px] min-w-0 shrink-[4] max-[760px]:order-1 max-[760px]:basis-full"
    >
      {expanded ? (
        trigger
      ) : (
        <Tooltip content="Every agent works in its own worktree, and so do you. Switch here to see or edit an agent’s, or start a new one.">
          {trigger}
        </Tooltip>
      )}
      {expanded ? (
        <div
          ref={box}
          onKeyDown={onKeyDown}
          style={boxPlacement}
          className="absolute left-0 z-[15] w-[min(580px,calc(100vw-24px))] overflow-auto rounded-control bg-surface-2 p-1 shadow-[0_16px_40px_rgb(0_0_0/0.6),0_0_0_1px_var(--color-line)]"
        >
          <div role="listbox" aria-label="Worktrees">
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
              aria-disabled={creating}
              onClick={() => makeFrom(base)}
              className={cx(
                option,
                'mt-1 rounded-t-none border-t border-line',
                creating && 'cursor-progress',
              )}
            >
              <span aria-hidden="true" className="text-small text-ok">
                +
              </span>
              <span className="text-row">New worktree from {base ?? 'the default branch'}</span>
              <span className={optionStatus}>{creating ? 'making it…' : 'your own, separate'}</span>
            </div>
            {base === null ? null : (
              <div
                role="option"
                tabIndex={-1}
                aria-selected={false}
                aria-disabled={creating}
                onClick={() => makeFrom(null)}
                className={cx(option, creating && 'cursor-progress')}
              >
                <span aria-hidden="true" className="text-small text-ok">
                  +
                </span>
                <span className="text-row">New worktree from the default branch</span>
                <span className={optionStatus}>your own, separate</span>
              </div>
            )}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              makeFromTyped();
            }}
            className={cx(optionLayout, creating && 'cursor-progress')}
          >
            <span aria-hidden="true" className="text-small text-ok">
              +
            </span>
            <TextInput
              aria-label="New worktree from a branch you type"
              placeholder="New worktree from another branch…"
              value={custom}
              disabled={creating}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setCustom(event.target.value)}
              className="px-2 py-1 font-mono text-label"
            />
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              disabled={creating || customBase === ''}
              className="max-[760px]:col-start-2 max-[760px]:justify-self-start"
            >
              Create
            </Button>
          </form>
          {current.mine ? (
            <button
              type="button"
              onClick={() => {
                close();
                onRemove();
              }}
              className={cx(option, 'w-full text-left')}
            >
              <span aria-hidden="true" className="text-small text-faint">
                −
              </span>
              <span className="text-row">Remove this worktree…</span>
              <span className={optionStatus}>yours: its folder and branch go</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
