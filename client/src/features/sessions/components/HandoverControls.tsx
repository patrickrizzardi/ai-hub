import type { ReactElement } from 'react';
import { useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { SheetRow } from '@/components/ui/SheetRow';
import { Tooltip } from '@/components/ui/Tooltip';

import type { SessionView } from '../api/types';
import { HAND_OFF_HOLD_TIP } from './HandOffControl';
import { HandoverDialog } from './HandoverDialog';

/** Who can hand a session over: the user, on one they started themselves and have not handed over. */
export const canHandOver = (session: SessionView): boolean =>
  session.parentSessionId === null &&
  session.handedTo === null &&
  session.replacedBySessionId === null;

interface HandoverControlsProps {
  readonly session: SessionView;
  /** The agent the session is handed to, for the tag. */
  readonly handedToName: string;
  /** Take back was pressed; the header owns the request, so it can show a refusal. */
  readonly onTakeBack: () => void;
  readonly takingBack: boolean;
  /** A hand-off is on its way: giving the session to another agent waits for it. */
  readonly held?: boolean;
  readonly row?: boolean;
}

/**
 * The session header's hand-over control, one that swaps between its two states as Pause does:
 * "Hand to…" on a session the user started and holds, and on one handed over a "Handed to" tag
 * with "Take back", which acts at once. A session an agent dispatched shows neither.
 */
export const HandoverControls = ({
  session,
  handedToName,
  onTakeBack,
  takingBack,
  held = false,
  row = false,
}: HandoverControlsProps): ReactElement | null => {
  const [open, setOpen] = useState(false);
  // a hand-over that lands closes the dialog: its row says so, whether or not a callback of the
  // request outlives the dialog, so Take back cannot find it still open
  if (open && session.handedTo !== null) {
    setOpen(false);
  }
  if (session.handedTo !== null) {
    return (
      <>
        <Tooltip
          content={`${handedToName} can see, message, pause and stop this session, and its finished turns report to ${handedToName}.`}
        >
          {row ? (
            <div
              tabIndex={0}
              className="flex min-h-12 items-center border-t border-line px-4 text-ui text-acc"
            >
              Handed to {handedToName}
            </div>
          ) : (
            <Badge tone="accent" tabIndex={0}>
              Handed to {handedToName}
            </Badge>
          )}
        </Tooltip>
        <Tooltip
          content={`Takes the session back. ${handedToName} loses it at once and is told. This session’s own work keeps running.`}
        >
          {row ? (
            <SheetRow
              icon={<Icon name="restore" size={18} />}
              label="Take back"
              onClick={() => {
                if (!takingBack) {
                  onTakeBack();
                }
              }}
              {...(takingBack ? { 'aria-disabled': true } : {})}
            />
          ) : (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                if (!takingBack) {
                  onTakeBack();
                }
              }}
              {...(takingBack ? { 'aria-disabled': true, className: 'opacity-40' } : {})}
            >
              Take back
            </Button>
          )}
        </Tooltip>
      </>
    );
  }
  if (!canHandOver(session)) {
    return null;
  }
  return (
    <>
      <Tooltip
        content={
          held
            ? HAND_OFF_HOLD_TIP
            : 'Give this session to an agent above it in the org chart. It reports to that agent from now on. You can take it back any time.'
        }
      >
        {row ? (
          <SheetRow
            icon={<Icon name="user" size={18} />}
            label="Hand to…"
            onClick={() => {
              if (!held) {
                setOpen(true);
              }
            }}
            {...(held ? { 'aria-disabled': true } : {})}
          />
        ) : (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (!held) {
                setOpen(true);
              }
            }}
            {...(held ? { 'aria-disabled': true, className: 'opacity-40' } : {})}
          >
            Hand to…
          </Button>
        )}
      </Tooltip>
      {open ? <HandoverDialog session={session} onClose={() => setOpen(false)} /> : null}
    </>
  );
};
