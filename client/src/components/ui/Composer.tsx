import type { KeyboardEvent, ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Button } from './Button';
import { Kbd } from './Kbd';
import { TextArea } from './TextArea';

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
   * column, under a hairline, with small buttons.
   */
  readonly variant?: 'page' | 'pane';
}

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
  const empty = value.trim() === '';
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter that confirms an input-method candidate is not a send
    if (
      event.key === 'Enter' &&
      (event.ctrlKey || event.metaKey) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (!empty) {
        onSend();
      }
    }
  };
  return (
    <div
      className={
        pane
          ? 'grid w-full flex-none gap-2 border-t border-line px-3 pt-2.5 pb-3'
          : '@container mx-auto grid w-full max-w-[760px] flex-none gap-2 px-4 pt-1.5 pb-4'
      }
    >
      <TextArea
        gripEdge="top"
        prose
        minHeight={48}
        aria-label={label}
        {...(placeholder === undefined ? {} : { placeholder })}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        {chips}
        {pane ? buttons : null}
        <span className="flex-1" />
        <span
          className={cx(
            'flex items-center gap-1 text-small leading-none text-faint max-sm:hidden',
            // beside four chips, Stop and Send the hint needs a box wider than the centre column
            !pane && '@max-[700px]:hidden',
          )}
        >
          <Kbd>Enter</Kbd> new line · <Kbd>{onMac() ? 'Cmd' : 'Ctrl'}</Kbd>+<Kbd>Enter</Kbd> send
        </span>
        {pane ? null : buttons}
        <Button size={size} disabled={empty} onClick={onSend}>
          Send
        </Button>
      </div>
    </div>
  );
};
