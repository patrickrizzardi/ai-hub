import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Button } from './Button';
import { Markdown } from './Markdown';
import { Spinner } from './Spinner';
import { Tooltip } from './Tooltip';
import { bubbleLook, imageBubbleWidth } from './UserMessage';

interface QueuedMessageProps {
  /** What you wrote, as markdown. */
  readonly source: string;
  /** The agent it is waiting for: "conductor". */
  readonly agent: string;
  /** What the agent is doing now, with its time: "bun test, 0:08". */
  readonly step: string;
  /**
   * Whether the agent is in a step that can be stopped: a tool call running, or a wait on its
   * agents. While it is, "Force send" shows; once it ends the message is delivered anyway and the
   * control goes.
   */
  readonly canForceSend: boolean;
  /** Stop the step in progress and deliver this message now. */
  readonly onForceSend: () => void;
  /**
   * The session is pausing or paused: the message is held and starts a turn only when the session
   * is resumed, so the line says that, and no step can be forced.
   */
  readonly held?: boolean;
  readonly fill?: boolean;
  /** Shown in the bubble above the words: the images the message carries. */
  readonly attachments?: ReactNode;
}

/** What "Force send" does, shown on hover and focus before it is pressed. */
export const forceSendWarning = (agent: string): string =>
  `Shows only while a tool call is running or the agent is waiting. Stops ${agent}'s current step and sends this now. A running command is killed and may leave a half-done state, and text ${agent} was still writing is lost.`;

/** What "held until resumed" means, shown on hover and focus. */
const heldTip = (agent: string): string =>
  `${agent} is paused, so nothing new reaches it. Held messages start one turn, in order, when you resume it.`;

interface QueuedWaitProps {
  readonly agent: string;
  readonly step: string;
  readonly canForceSend: boolean;
  readonly onForceSend: () => void;
  readonly held?: boolean;
  readonly align?: 'start' | 'end';
}

export const QueuedWait = ({
  agent,
  step,
  canForceSend,
  onForceSend,
  held = false,
  align = 'end',
}: QueuedWaitProps): ReactElement => (
  <div
    className={cx(
      'flex flex-wrap items-center gap-2 text-small leading-[1.3] text-dim',
      align === 'end' ? 'justify-end' : 'justify-start',
    )}
  >
    {held ? (
      <Tooltip content={heldTip(agent)}>
        <span tabIndex={0}>Held until resumed</span>
      </Tooltip>
    ) : (
      <>
        <Spinner size={12} label="Waiting" />
        <span>
          Reaches {agent} after its current step:{' '}
          <b className="font-mono font-medium text-fg">{step}</b>
        </span>
      </>
    )}
    {canForceSend && !held ? (
      <Tooltip content={forceSendWarning(agent)}>
        <Button variant="warn-outline" size="sm" onClick={onForceSend}>
          Force send
        </Button>
      </Tooltip>
    ) : null}
  </div>
);

/**
 * A message you sent while the agent was busy: a dashed outline, and under it what it is waiting
 * on. It reaches the agent after its current step. While that step can be stopped, a small amber
 * "Force send" sits beside the line: one press stops the step and hands the agent the message now,
 * and its tooltip says what that can lose. While the session is paused the line reads "held until
 * resumed" instead and there is nothing to force.
 */
export const QueuedMessage = ({
  source,
  agent,
  step,
  canForceSend,
  onForceSend,
  held = false,
  fill = false,
  attachments,
}: QueuedMessageProps): ReactElement => (
  <div
    className={cx(
      'grid gap-1 justify-self-end',
      fill ? 'w-full' : 'max-w-[80%] max-sm:max-w-[88%]',
      attachments !== undefined && !fill && imageBubbleWidth,
    )}
  >
    <span className="text-right text-small leading-none font-medium text-dim">You · queued</span>
    <div
      className={cx(
        bubbleLook,
        'grid min-w-0 gap-2.5 bg-transparent ring-acc-dash outline-1 -outline-offset-1 outline-acc-dash outline-dashed',
      )}
    >
      {attachments}
      {source.trim() === '' && attachments !== undefined ? null : (
        <Markdown source={source} size="bubble" />
      )}
    </div>
    <QueuedWait
      agent={agent}
      step={step}
      canForceSend={canForceSend}
      onForceSend={onForceSend}
      held={held}
    />
  </div>
);
