import type { KeyboardEvent, ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Button } from './Button';
import { Kbd } from './Kbd';
import { TextArea } from './TextArea';
import { Tooltip } from './Tooltip';

interface ComposerProps {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  /** Called with Send, or Ctrl+Enter (Cmd+Enter on a Mac), when there is something to send. */
  readonly onSend: () => void;
  /** Names the box for screen readers: "Message conductor". */
  readonly label: string;
  readonly placeholder?: string;
  /** Chips beside the controls saying who this reaches and how: the agent, model, effort, project. */
  readonly chips?: ReactNode;
  /** Shows "Stop turn" while the agent is mid-turn; called when it is pressed. */
  readonly onStop?: () => void;
  /** The label of the stop button; "Stop turn" unless the box belongs to a pane's agent ("Stop"). */
  readonly stopLabel?: string;
  /** Buttons before Stop, such as the agent pane's Pause. */
  readonly actions?: ReactNode;
  /**
   * `page` is the centred box under a transcript; `pane` fills the foot of the agent pane's narrow
   * column, under a hairline, with small buttons; `panel` fills the column it is put in, with no
   * margin of its own, for a form (the start panel's first message).
   */
  readonly variant?: 'page' | 'pane' | 'panel';
  /** The send button's words when it does more than send: "Start session". */
  readonly sendLabel?: string;
  /** The verb in the key hint, "Ctrl+Enter send"; follows `sendLabel`: "start". */
  readonly hintVerb?: string;
  /** What the send button does, shown on hover and focus. */
  readonly sendTip?: string;
  /**
   * Hands the gate to the caller: a reason the message cannot go yet, or null when it can. While
   * it is a reason the button stays focusable (aria-disabled) so its tooltip can say what is
   * missing. Left out, the box gates itself on an empty message and the button is plainly disabled.
   */
  readonly blockedReason?: string | null;
}

/** The box's own layout: the page's centred column, the pane's foot, or the column a form is in. */
const boxLayouts = {
  page: '@container mx-auto grid w-full max-w-[760px] flex-none gap-2 px-4 pt-1.5 pb-4',
  pane: 'grid w-full flex-none gap-2 border-t border-line px-3 pt-2.5 pb-3',
  panel: '@container grid w-full gap-2',
} as const;

const onMac = (): boolean => /Mac|iPhone|iPad/.test(navigator.userAgent);

/**
 * The message box under a transcript. Enter adds a new line, so a half-written message is never
 * sent by accident; Ctrl+Enter (Cmd+Enter on a Mac) or Send sends it. The box grows from a grip on
 * its top edge: drag up, or focus the grip and press the arrow keys.
 */
export const Composer = ({
  value,
  onValueChange,
  onSend,
  label,
  placeholder,
  chips,
  onStop,
  stopLabel = 'Stop turn',
  actions,
  variant = 'page',
  sendLabel = 'Send',
  hintVerb = 'send',
  sendTip,
  blockedReason,
}: ComposerProps): ReactElement => {
  const pane = variant === 'pane';
  const size = pane ? 'sm' : 'md';
  const buttons = (
    <>
      {actions}
      {onStop === undefined ? null : (
        <Button variant="danger" size={size} onClick={onStop}>
          {stopLabel}
        </Button>
      )}
    </>
  );
  const gated = blockedReason !== undefined;
  const blocked = gated ? blockedReason !== null : value.trim() === '';
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter that confirms an input-method candidate is not a send
    if (
      event.key === 'Enter' &&
      (event.ctrlKey || event.metaKey) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (!blocked) {
        onSend();
      }
    }
  };
  const tip = typeof blockedReason === 'string' ? blockedReason : sendTip;
  const button = (
    <Button
      size={size}
      disabled={!gated && blocked}
      onClick={() => {
        if (!blocked) {
          onSend();
        }
      }}
      {...(gated && blocked ? { 'aria-disabled': true, className: 'opacity-40' } : {})}
    >
      {sendLabel}
    </Button>
  );
  const sendButton = tip === undefined ? button : <Tooltip content={tip}>{button}</Tooltip>;
  return (
    <div className={boxLayouts[variant]}>
      <TextArea
        gripEdge="top"
        prose
        minHeight={variant === 'panel' ? 96 : 48}
        aria-label={label}
        {...(placeholder === undefined ? {} : { placeholder })}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {/* the chips wrap among themselves; the buttons stay on one line at the right, so Send never
          drops under them when Stop or Pause joins the row mid-turn */}
      <div className="flex items-center gap-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {chips}
          {pane ? buttons : null}
        </div>
        <div className="flex flex-none items-center gap-1.5">
          <span
            className={cx(
              'flex items-center gap-1 text-small leading-none whitespace-nowrap text-faint',
              // the form's bar has room, so its hint stays; the others need the room for their buttons
              variant !== 'panel' && 'max-sm:hidden',
              // beside four chips, Stop and Send the hint needs a box wider than the centre column
              variant === 'page' && '@max-[700px]:hidden',
            )}
          >
            <Kbd>Enter</Kbd> new line · <Kbd>{onMac() ? 'Cmd' : 'Ctrl'}</Kbd>+<Kbd>Enter</Kbd>{' '}
            {hintVerb}
          </span>
          {pane ? null : buttons}
          {sendButton}
        </div>
      </div>
    </div>
  );
};
