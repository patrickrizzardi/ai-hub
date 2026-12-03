import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';

import type { ButtonSize, ButtonVariant } from './Button';
import { Button } from './Button';
import { Icon } from './Icon';

type CopyState = 'idle' | 'copied' | 'failed';

interface CopyButtonProps {
  /** What lands on the clipboard. */
  readonly text: string;
  /** `box` is the code block's button; `text` the plain action in a message's footer. */
  readonly look?: 'box' | 'text';
  /**
   * Names what is copied when several Copy buttons share a screen: "Copy Agent definition text".
   * It names the button only while it says "Copy", so "Copied" is what a screen reader hears
   * after the click.
   */
  readonly label?: string;
  /** What the button says before the click, when "Copy" is not enough: "Copy all". */
  readonly idleWord?: string;
  /** The look of the `box` button: a quiet ghost unless it stands alone in a header. */
  readonly variant?: ButtonVariant;
  /** The `box` button's size: `sm` unless it stands beside a field of its own height. */
  readonly size?: ButtonSize;
  /** Extra classes for the `box` button, such as a taller padding in a header. */
  readonly className?: string;
  /** The `box` button leads with the copy mark (the Services boards' log well). */
  readonly icon?: boolean;
}

const words: Record<CopyState, string> = { idle: 'Copy', copied: 'Copied', failed: 'Not copied' };

/** "Copy", then "Copied" for a moment; "Not copied" when the browser refuses the clipboard. */
export const CopyButton = ({
  text,
  look = 'box',
  label,
  idleWord = words.idle,
  variant = 'ghost',
  size = 'sm',
  className,
  icon = false,
}: CopyButtonProps): ReactElement => {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => (): void => clearTimeout(timer.current), []);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1600);
  };
  const onClick = (): void => inBackground(copy());
  const name = state === 'idle' ? label : undefined;
  const word = state === 'idle' ? idleWord : words[state];

  if (look === 'box') {
    return (
      <Button
        variant={variant}
        size={size}
        aria-live="polite"
        aria-label={name}
        onClick={onClick}
        {...(className === undefined ? {} : { className })}
      >
        {icon ? <Icon name="copy" size={13} strokeWidth={2} /> : null}
        {word}
      </Button>
    );
  }
  return (
    <button
      type="button"
      aria-live="polite"
      aria-label={name}
      onClick={onClick}
      className={cx(
        'border-0 bg-transparent p-0 text-small leading-none hover:text-fg',
        state === 'failed' ? 'text-crit' : 'text-dim',
      )}
    >
      {word}
    </button>
  );
};
