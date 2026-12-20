import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

interface JumpToEndProps {
  readonly shown: boolean;
  readonly unseen: number;
  readonly onJump: () => void;
}

const maxCount = 99;

export const JumpToEnd = ({ shown, unseen, onJump }: JumpToEndProps): ReactElement => {
  const count = unseen > maxCount ? `${maxCount}+` : String(unseen);
  return (
    <button
      type="button"
      aria-hidden={!shown}
      tabIndex={shown ? 0 : -1}
      aria-label={unseen === 0 ? 'Jump to latest' : `Jump to latest, ${count} new`}
      onClick={onJump}
      className={cx(
        'absolute bottom-0 left-1/2 z-10 flex h-8 -translate-x-1/2 translate-y-1/2 items-center justify-center gap-1.5 rounded-control border border-control-edge bg-surface-2 text-label font-medium whitespace-nowrap text-fg shadow-[0_8px_24px_rgb(0_0_0/0.5)] transition-[opacity,visibility] hover:border-dim hover:bg-hover max-sm:h-11 max-sm:min-w-11',
        unseen === 0 ? 'w-8 max-sm:w-11' : 'px-3',
        shown
          ? 'visible opacity-100 duration-[120ms] ease-out'
          : 'invisible opacity-0 duration-[80ms]',
      )}
    >
      <Icon name="down" size={14} />
      {unseen === 0 ? null : <span className="font-mono text-acc">{count} new</span>}
    </button>
  );
};
