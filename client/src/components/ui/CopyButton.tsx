import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';

import { Button } from './Button';

type CopyState = 'idle' | 'copied' | 'failed';

interface CopyButtonProps {
  /** What lands on the clipboard. */
  readonly text: string;
  /** `box` is the code block's button; `text` the plain action in a message's footer. */
  readonly look?: 'box' | 'text';
}

const words: Record<CopyState, string> = { idle: 'Copy', copied: 'Copied', failed: 'Not copied' };

/** "Copy", then "Copied" for a moment; "Not copied" when the browser refuses the clipboard. */
export const CopyButton = ({ text, look = 'box' }: CopyButtonProps): ReactElement => {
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

  if (look === 'box') {
    return (
      <Button variant="ghost" size="sm" aria-live="polite" onClick={onClick}>
        {words[state]}
      </Button>
    );
  }
  return (
    <button
      type="button"
      aria-live="polite"
      onClick={onClick}
      className={cx(
        'border-0 bg-transparent p-0 text-small leading-none hover:text-fg',
        state === 'failed' ? 'text-crit' : 'text-dim',
      )}
    >
      {words[state]}
    </button>
  );
};
