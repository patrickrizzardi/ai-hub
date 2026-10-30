import type { KeyboardEvent, ReactElement, ReactNode } from 'react';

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
}: ComposerProps): ReactElement => {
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
    <div className="mx-auto grid w-full max-w-[760px] flex-none gap-2 px-4 pt-1.5 pb-4">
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
        <span className="flex-1" />
        <span className="flex items-center gap-1 text-small leading-none text-faint max-sm:hidden">
          <Kbd>Enter</Kbd> new line · <Kbd>{onMac() ? 'Cmd' : 'Ctrl'}</Kbd>+<Kbd>Enter</Kbd> send
        </span>
        {onStop === undefined ? null : (
          <Button variant="danger" onClick={onStop}>
            Stop turn
          </Button>
        )}
        <Button disabled={empty} onClick={onSend}>
          Send
        </Button>
      </div>
    </div>
  );
};
