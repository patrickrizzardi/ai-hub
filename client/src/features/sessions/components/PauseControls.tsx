import type { ReactElement } from 'react';

import type { ButtonSize } from '@/components/ui/Button';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';

import type { SessionView } from '../api/types';

interface PauseControlsProps {
  readonly session: SessionView;
  /** The agent is working: a run is open, or a message just started one. */
  readonly active: boolean;
  readonly onPause: () => void;
  readonly onResume: () => void;
  readonly size: ButtonSize;
}

/**
 * Pause and Resume for one session, drawn from its row's `pause` so that no control is ever dead.
 * Running or waiting, not paused: Pause. Pausing (the turn has not closed yet): a disabled
 * "Pausing…" and a Resume that cancels it. Paused: Resume. Idle and not paused: nothing, since
 * there is no turn to hold after.
 */
export const PauseControls = ({
  session,
  active,
  onPause,
  onResume,
  size,
}: PauseControlsProps): ReactElement | null => {
  if (session.pause === 'none') {
    return active ? (
      <Tooltip content="The agent finishes its current turn, then holds every new message until you resume it.">
        <Button variant="ghost" size={size} onClick={onPause}>
          Pause
        </Button>
      </Tooltip>
    ) : null;
  }
  return (
    <>
      {session.pause === 'pausing' ? (
        <Tooltip content="The agent holds when this turn's closing reply lands. Messages you send now are already held.">
          <Button variant="ghost" size={size} aria-disabled className="opacity-40">
            Pausing…
          </Button>
        </Tooltip>
      ) : null}
      <Tooltip
        content={
          session.pause === 'pausing'
            ? 'Cancels the pause: the agent carries on and takes new messages as before.'
            : 'The held messages start one turn, in order.'
        }
      >
        <Button variant="secondary" size={size} onClick={onResume}>
          Resume
        </Button>
      </Tooltip>
    </>
  );
};
