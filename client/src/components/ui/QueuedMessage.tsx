import type { ReactElement } from 'react';
import { useState } from 'react';

import { cx } from '@/lib/cx';

import { Button } from './Button';
import { Dialog } from './Dialog';
import { Markdown } from './Markdown';
import { Spinner } from './Spinner';
import { Tooltip } from './Tooltip';
import { bubbleLook } from './UserMessage';

interface QueuedMessageProps {
  /** What you wrote, as markdown. */
  readonly source: string;
  /** The agent it is waiting for: "conductor". */
  readonly agent: string;
  /** What the agent is doing now, with its time: "bun test, 0:08". */
  readonly step: string;
  /**
   * Whether the step in progress can be stopped. While it can, "Stop and send" shows; once the
   * step ends the message is delivered anyway and the control goes.
   */
  readonly canStopAndSend: boolean;
  /** Called once the user has confirmed: stop the step and deliver this message now. */
  readonly onStopAndSend: () => void;
  readonly fill?: boolean;
}

/** The wording the confirmation uses, as the parked "Stop and send" entry sets it. */
export const stopAndSendWarning =
  "Stop the agent's current step and send this now? A running command is killed and may leave a half-done state, and text the agent was still writing is discarded.";

/**
 * A message you sent while the agent was busy: a dashed outline, and under it what it is waiting
 * on. While that step can be stopped an amber "Stop and send" sits beside the line; it asks to
 * confirm, then calls `onStopAndSend`, which stops the step and hands the agent the message now.
 */
export const QueuedMessage = ({
  source,
  agent,
  step,
  canStopAndSend,
  onStopAndSend,
  fill = false,
}: QueuedMessageProps): ReactElement => {
  const [confirming, setConfirming] = useState(false);
  // The step the dialog would stop has ended: close it, so a late confirm never stops the next step
  // (and it does not reopen by itself when the next stoppable step starts).
  if (confirming && !canStopAndSend) setConfirming(false);
  return (
    <div className={cx('grid gap-1 justify-self-end', fill ? 'w-full' : 'max-w-[80%]')}>
      <span className="text-right text-small leading-none font-medium text-dim">You · queued</span>
      <div
        className={cx(
          bubbleLook,
          'bg-transparent ring-acc-dash outline-1 -outline-offset-1 outline-acc-dash outline-dashed',
        )}
      >
        <Markdown source={source} size="bubble" />
      </div>
      <div className="flex items-center justify-end gap-2 text-small leading-[1.3] text-dim">
        <Spinner size={12} label="Waiting" />
        <span>
          Reaches {agent} after its current step:{' '}
          <b className="font-mono font-medium text-fg">{step}</b>
        </span>
        {canStopAndSend ? (
          <Tooltip
            content={`Stops ${agent}'s current step and hands it your message now. Shown only while that step can be stopped; once it finishes the message is delivered anyway.`}
          >
            <Button variant="warn-outline" size="sm" onClick={() => setConfirming(true)}>
              Stop and send
            </Button>
          </Tooltip>
        ) : null}
      </div>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Stop and send"
        description={stopAndSendWarning}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="warn"
              onClick={() => {
                setConfirming(false);
                onStopAndSend();
              }}
            >
              Stop and send
            </Button>
          </>
        }
      >
        <p className="m-0 text-ui leading-normal text-dim">
          {agent} gets your message the moment its step stops.
        </p>
      </Dialog>
    </div>
  );
};
