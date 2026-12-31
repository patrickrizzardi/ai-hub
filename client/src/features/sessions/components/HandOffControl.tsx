import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button, buttonClasses } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { SheetRow } from '@/components/ui/SheetRow';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { useNow } from '@/lib/clock';
import { formatElapsed } from '@/lib/duration';

import type { SessionView } from '../api/types';
import type { HandOffRequest } from '../handOffState';
import { useHandingOffSince } from '../handOffState';
import { LINK_CLASS } from '@/components/ui/linkClass';

/** What a held Retire, Hand to… or message box says while a hand-off is on its way. */
export const HAND_OFF_HOLD_TIP = 'Wait for the hand-off to finish.';
export const HAND_OFF_HOLD_NOTE = 'Handing off. Message the new session once it opens.';

interface HandOffControlProps {
  readonly session: SessionView;
  readonly agentName: string;
  /** The session's context fill as the pane shows it ("87% · 174k / 200k"); null when unknown. */
  readonly contextText: string | null;
  /** How many agents below the session are running, which move to the successor. */
  readonly agentsRunning: number;
  readonly request: HandOffRequest;
  /** The chip's wording: the header names the note, the narrow Agents panel keeps it short. */
  readonly chipText: string;
  readonly row?: boolean;
}

/**
 * The Hand off button and its one confirm, a popover under the button. While the hub's hand-off
 * is on its way the button gives way to a status chip with the elapsed time. Where it sits (the
 * session header, or the Agents panel beside Open full) is the caller's; the refusal, if any, is
 * shown by the caller with `HandOffFailure`.
 */
export const HandOffControl = ({
  session,
  agentName,
  contextText,
  agentsRunning,
  request,
  chipText,
  row = false,
}: HandOffControlProps): ReactElement => {
  const [open, setOpen] = useState(false);
  // after Hand off is confirmed focus returns to the button, whose tip would cover a refusal
  // shown just below it; the tip stays shut until the pointer or focus leaves the button
  const [tipOpen, setTipOpen] = useState(false);
  const [tipQuiet, setTipQuiet] = useState(false);
  const endQuietTip = (): void => {
    setTipQuiet(false);
    setTipOpen(false);
  };
  const since = useHandingOffSince(session);
  const now = useNow();
  if (since !== null) {
    return (
      <span
        role="status"
        className="inline-flex items-center gap-[7px] rounded-chip bg-acc-soft px-[9px] py-1.5 text-label leading-none font-medium whitespace-nowrap text-acc"
      >
        <span aria-hidden="true">
          <Spinner size={13} label="" />
        </span>
        {chipText}
        <span className="font-mono text-acc-2">{formatElapsed(now - since)}</span>
      </span>
    );
  }
  const moves =
    agentsRunning > 0
      ? `Its ${agentsRunning} running ${agentsRunning === 1 ? 'agent' : 'agents'}, open questions, cards and worktree move`
      : 'Its agents, open questions, cards and worktree move';
  return (
    <RadixPopover.Root open={open} onOpenChange={setOpen}>
      <Tooltip
        open={tipOpen && !tipQuiet}
        onOpenChange={setTipOpen}
        content={`Start a fresh ${agentName} session that carries on this work from a note this one writes. Its agents, questions, cards and worktree move over, and this session is retired.`}
      >
        <RadixPopover.Trigger asChild>
          {row ? (
            <SheetRow
              icon={<Icon name="send" size={18} />}
              label="Hand off"
              onBlur={endQuietTip}
              onPointerLeave={endQuietTip}
              {...(request.pending ? { 'aria-disabled': true } : {})}
            />
          ) : (
            <Button
              variant="secondary"
              size="sm"
              onBlur={endQuietTip}
              onPointerLeave={endQuietTip}
              {...(request.pending ? { 'aria-disabled': true, className: 'opacity-40' } : {})}
            >
              Hand off
            </Button>
          )}
        </RadixPopover.Trigger>
      </Tooltip>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align="end"
          sideOffset={6}
          aria-labelledby={`hand-off-title-${session.id}`}
          // the confirm's own button takes the focus, not the dialog box
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement)
              .querySelector<HTMLElement>('[data-confirm]')
              ?.focus();
          }}
          className="z-30 grid w-[360px] max-w-[calc(100vw-24px)] gap-2.5 rounded-control bg-surface-2 px-3.5 pt-3.5 pb-3 text-left shadow-[0_12px_32px_rgb(0_0_0/0.55)] ring-1 ring-line-strong"
        >
          <h4
            id={`hand-off-title-${session.id}`}
            className="m-0 text-ui leading-tight font-semibold"
          >
            Hand off {agentName} to a fresh session?
          </h4>
          <p className="m-0 text-ui leading-normal text-prose">
            It writes a hand-off note (about a minute), then a new {agentName} session picks up from
            that note. {moves} to the new session, and this one is retired.
          </p>
          {contextText === null ? null : (
            <div className="font-mono text-small text-dim">
              context <b className="font-medium text-warn">{contextText}</b>
            </div>
          )}
          <p className="m-0 text-label text-dim">
            This can’t be undone. The transcript stays readable here.
          </p>
          <div className="flex justify-end gap-2 pt-0.5">
            <RadixPopover.Close asChild>
              <Button variant="ghost">Cancel</Button>
            </RadixPopover.Close>
            <Button
              data-confirm=""
              onClick={() => {
                setOpen(false);
                setTipQuiet(true);
                request.send();
              }}
            >
              Hand off
            </Button>
          </div>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};

/**
 * The hub's refusals the owner can act on, by the fixed 409 message the hub sends
 * (server/modules/sessions/handOff.ts refusalOf), each with the mockup's wording.
 */
const knownRefusals: Readonly<Record<string, { readonly line: string; readonly why: string }>> = {
  'This session is retired.': {
    line: 'Can’t hand off a retired session.',
    why: 'Bring it back first, then hand it off.',
  },
  'A consult session cannot be handed off.': {
    line: 'Can’t hand off a consult session.',
    why: 'It answers one question and ends; ask a new one instead.',
  },
};

/**
 * The hub's refusal, or the request's failure, under the chips. A refusal that waiting or retrying
 * cannot change (retired, consult) is an amber notice with the reason; anything else is the red
 * "didn't finish" notice with the hub's words and Try again.
 */
export const HandOffFailure = ({
  refusal,
  onRetry,
  className = '',
}: {
  readonly refusal: string;
  readonly onRetry: () => void;
  readonly className?: string;
}): ReactElement => {
  const known = knownRefusals[refusal];
  if (known !== undefined) {
    return (
      <div
        role="status"
        className={`flex items-start gap-2.5 rounded-control bg-warn-wash px-3 py-[9px] text-ui leading-[1.45] text-fg ring-1 ring-warn-hair ring-inset ${className}`}
      >
        <span aria-hidden="true" className="font-mono font-semibold text-warn">
          !
        </span>
        <span>
          <b className="font-semibold">{known.line}</b> {known.why}
        </span>
      </div>
    );
  }
  return (
    <div
      role="alert"
      className={`flex items-start gap-2.5 rounded-control bg-crit-wash px-3 py-[9px] text-ui leading-[1.45] text-fg ring-1 ring-crit-edge ring-inset ${className}`}
    >
      <span aria-hidden="true" className="font-mono font-semibold text-crit">
        ✕
      </span>
      <span>
        <b className="font-semibold">Hand-off didn’t finish.</b> {refusal}
      </span>
      <span className="ml-auto flex flex-none gap-1.5">
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </span>
    </div>
  );
};

/** The notice under a new session's header: it began as a hand-off from `earlierId`'s session. */
export const HandedOffNotice = ({
  agentName,
  earlierId,
  onDismiss,
}: {
  readonly agentName: string;
  readonly earlierId: string;
  readonly onDismiss: () => void;
}): ReactElement => (
  <div
    role="status"
    className="mx-4 mt-3 flex flex-none items-start gap-2.5 rounded-control bg-acc-tint px-3 py-[9px] text-ui leading-[1.45] text-fg ring-1 ring-acc-hair ring-inset"
  >
    <span aria-hidden="true" className="font-mono font-semibold text-acc">
      ⇢
    </span>
    <span>
      <b className="font-semibold">Handed off.</b> This is the new {agentName} session. It started
      from the note the earlier one wrote; the earlier session is retired.{' '}
      <Link to={`?id=${earlierId}`} className={LINK_CLASS}>
        Open the earlier session
      </Link>
    </span>
    <span className="ml-auto flex flex-none">
      <Button variant="ghost" size="sm" aria-label="Dismiss" onClick={onDismiss}>
        ✕
      </Button>
    </span>
  </div>
);

/** The old session's foot, in place of its message box: it was handed off, and where it went on. */
export const ContinuedIn = ({ successorId }: { readonly successorId: string }): ReactElement => (
  <div className="flex flex-none flex-wrap items-center gap-3.5 border-t border-line-solid bg-rail px-4 py-3.5">
    <span className="min-w-[220px] flex-1 text-ui leading-normal text-prose">
      <b className="font-semibold text-fg">This session was handed off.</b> Its work goes on in the
      new session; this transcript stays here to read.
    </span>
    <Link
      to={`?id=${successorId}`}
      className={`${buttonClasses('primary', 'md')} max-sm:min-h-11 max-sm:w-full`}
    >
      Continued in →
    </Link>
  </div>
);
