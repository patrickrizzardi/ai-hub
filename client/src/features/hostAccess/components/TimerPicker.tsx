import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { cx } from '@/lib/cx';
import { statusLabels } from '@/lib/cards';
import { describeFailure } from '@/lib/failure';
import { inBackground } from '@/lib/background';

import { useBoard } from '../../board/api/queries';
import { endsLabel, MAX_GRANT_HOURS, parseGrantHours } from '../logic/grantClock';
import type { TimerChoice } from '../logic/timerChoice';
import { openCards, openPlans, untilOf } from '../logic/timerChoice';
import { LINK_CLASS_TIGHT } from '@/components/ui/linkClass';

const optionLook =
  'grid cursor-pointer grid-cols-[16px_1fr] gap-2 rounded-control p-2 text-ui text-prose hover:bg-hover';
const selectLook =
  'mt-1.5 h-7 w-full min-w-0 rounded-control bg-bg px-1.5 text-label text-fg ring-1 ring-control-edge outline-none ring-inset focus:ring-acc';

const radioLook = (selected: boolean): string =>
  cx(
    'mt-0.5 size-3.5 flex-none rounded-round ring-[1.5px] ring-control-edge ring-inset',
    selected && 'bg-acc ring-acc',
  );

/**
 * The pick list under "Until a card is done" and "Until a plan is done": the user's own open cards or
 * plans from the board read (GET /board), read when the popover opens. The hub still checks the pick
 * (404 for one that is not the user's, 409 for one already done or cancelled) and its answer shows
 * where the grant is made.
 */
const BoardPick = ({
  kind,
  picked,
  onPick,
}: {
  readonly kind: 'task' | 'plan';
  readonly picked: number | null;
  readonly onPick: (id: number) => void;
}): ReactElement => {
  const board = useBoard({ kind: 'all' });
  const noun = kind === 'task' ? 'card' : 'plan';
  if (board.data === undefined) {
    return board.isError ? (
      <span role="alert" className="mt-1.5 flex flex-wrap items-center gap-2 text-small text-crit">
        ✕ Couldn’t load your {noun}s: {describeFailure(board.error).message}
        <Button variant="secondary" size="sm" onClick={() => inBackground(board.refetch())}>
          Retry
        </Button>
      </span>
    ) : (
      <span className="mt-1.5 block text-small text-dim">Loading your {noun}s…</span>
    );
  }
  const options =
    kind === 'task'
      ? openCards(board.data).map((card) => ({
          id: card.id,
          text: `#${card.id} ${card.title} · ${statusLabels[card.status]}`,
        }))
      : openPlans(board.data).map((plan) => ({ id: plan.id, text: `#${plan.id} ${plan.title}` }));
  if (options.length === 0) {
    return <span className="mt-1.5 block text-small text-dim">You have no open {noun}s.</span>;
  }
  return (
    <select
      aria-label={kind === 'task' ? 'Card' : 'Plan'}
      value={options.some((option) => option.id === picked) ? String(picked) : ''}
      onChange={(event) => onPick(Number(event.target.value))}
      className={selectLook}
    >
      <option value="" disabled>
        Pick a {noun}…
      </option>
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.text}
        </option>
      ))}
    </select>
  );
};

/**
 * The timer's popover: for a number of hours, until a card is done, until a plan is done, or no limit,
 * applied with the button. A card or plan is picked from the user's own open ones.
 */
export const TimerPicker = ({
  trigger,
  choice,
  granted,
  pending,
  now,
  onApply,
  asLink = false,
}: {
  readonly trigger: string;
  readonly choice: TimerChoice;
  readonly granted: boolean;
  readonly pending: boolean;
  readonly now: number;
  readonly onApply: (choice: TimerChoice) => void;
  /** The trigger is a text link beside a timer shown elsewhere (an access request's "Edit"), not a button. */
  readonly asLink?: boolean;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(choice);
  const hours = parseGrantHours(draft.hoursText);
  const valid = untilOf(draft) !== null;
  const radio = (mode: TimerChoice['mode']): ReactElement => (
    <>
      <input
        type="radio"
        name="ssh-timer"
        className="sr-only"
        checked={draft.mode === mode}
        onChange={() => setDraft({ ...draft, mode })}
      />
      <span aria-hidden="true" className={radioLook(draft.mode === mode)} />
    </>
  );
  return (
    <RadixPopover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setDraft(choice);
        }
        setOpen(next);
      }}
    >
      <RadixPopover.Trigger asChild>
        {asLink ? (
          <button
            type="button"
            aria-label="Edit the timer"
            disabled={pending}
            className={cx(
              LINK_CLASS_TIGHT,
              'cursor-pointer border-0 bg-transparent p-0 text-small max-sm:min-h-11',
            )}
          >
            {trigger}
          </button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Timer: ${trigger}`}
            disabled={pending}
            className="max-sm:min-h-11"
          >
            {trigger} ▾
          </Button>
        )}
      </RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label="How long ssh access lasts"
          className="z-30 grid max-h-[var(--radix-popover-content-available-height)] w-[300px] max-w-[calc(100vw-32px)] gap-1 overflow-auto rounded-control bg-surface-2 p-1.5 ring-1 ring-line-strong"
        >
          <div role="radiogroup" aria-label="Timer" className="grid gap-0.5">
            <label className={optionLook}>
              {radio('hours')}
              <span>
                For a number of hours
                <span className="mt-1.5 flex items-center gap-1.5">
                  <input
                    aria-label="Hours"
                    inputMode="numeric"
                    value={draft.hoursText}
                    onFocus={() => setDraft({ ...draft, mode: 'hours' })}
                    onChange={(event) =>
                      setDraft({ ...draft, mode: 'hours', hoursText: event.target.value })
                    }
                    aria-invalid={draft.mode === 'hours' && hours === null}
                    className="h-7 w-14 rounded-control bg-bg px-2 font-mono text-label text-fg ring-1 ring-control-edge outline-none ring-inset focus:ring-acc aria-invalid:ring-crit"
                  />
                  <span className="text-small text-dim">
                    {hours === null
                      ? `1 to ${MAX_GRANT_HOURS}`
                      : `hours, ends ${endsLabel(now + hours * 3_600_000, now)}`}
                  </span>
                </span>
              </span>
            </label>
            <label className={optionLook}>
              {radio('task')}
              <span className="min-w-0">
                Until a card is done
                <small className="mt-0.5 block text-small leading-[1.4] text-dim">
                  Pick a card; access ends when it reaches done or cancelled.
                </small>
                {draft.mode === 'task' ? (
                  <BoardPick
                    kind="task"
                    picked={draft.taskId}
                    onPick={(taskId) => setDraft({ ...draft, taskId })}
                  />
                ) : null}
              </span>
            </label>
            <label className={optionLook}>
              {radio('plan')}
              <span className="min-w-0">
                Until a plan is done
                <small className="mt-0.5 block text-small leading-[1.4] text-dim">
                  Ends when the plan is done or cancelled.
                </small>
                {draft.mode === 'plan' ? (
                  <BoardPick
                    kind="plan"
                    picked={draft.planId}
                    onPick={(planId) => setDraft({ ...draft, planId })}
                  />
                ) : null}
              </span>
            </label>
            <label className={optionLook}>
              {radio('noLimit')}
              <span>
                No limit
                <small className="mt-0.5 block text-small leading-[1.4] text-dim">
                  No end. You revoke it.
                </small>
              </span>
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!valid}
              onClick={() => {
                onApply(draft);
                setOpen(false);
              }}
            >
              {granted ? 'Set timer' : 'Use this timer'}
            </Button>
          </div>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};
