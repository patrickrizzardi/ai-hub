import { plural } from '@/lib/words';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';

import type { Landing } from '../logic/ledger';
import { cardsWord } from '../logic/words';
import { RejectReason } from './RejectReason';
import { Spin } from './Spin';

export const SelectionBar = ({
  count,
  landing,
  making,
  onClear,
  onMake,
  onReject,
}: {
  readonly count: number;
  readonly landing: ReadonlyArray<Landing>;
  readonly making: boolean;
  readonly onClear: () => void;
  readonly onMake: () => void;
  readonly onReject: (reason: string) => void;
}): ReactElement => {
  const [rejecting, setRejecting] = useState(false);
  const buttonSize = 'min-h-7 max-sm:min-h-10 max-sm:flex-1';
  return (
    <div
      role="region"
      aria-label="Selected lessons"
      className="flex-none border-t border-line-strong bg-surface-2 px-[clamp(12px,8px+1vw,28px)] py-2.5 shadow-[0_-1px_0_var(--color-bg)]"
    >
      <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-ui leading-none font-semibold">{count} selected</span>
        <span className="text-label leading-normal text-dim">
          Cards go to each lesson’s plan project:{' '}
          {landing.map((one, position) => (
            <span key={one.project}>
              {position === 0 ? '' : ' · '}
              <b className="font-medium text-fg">{one.project}</b> {one.count}
            </span>
          ))}
        </span>
        <div className="ml-auto flex flex-wrap gap-2 max-sm:ml-0 max-sm:w-full">
          <Button
            size="sm"
            variant="ghost"
            className={buttonSize}
            disabled={making}
            onClick={onClear}
          >
            Clear
          </Button>
          <Button
            size="sm"
            variant="danger"
            className={buttonSize}
            disabled={making}
            onClick={() => setRejecting(true)}
          >
            Reject…
          </Button>
          <Button
            size="sm"
            className={buttonSize}
            aria-disabled={making}
            onClick={() => (making ? undefined : onMake())}
          >
            {making ? <Spin /> : null}
            {making ? `Making ${cardsWord(count)}…` : `Make ${cardsWord(count)}`}
          </Button>
        </div>
      </div>
      {rejecting && !making ? (
        <div className="mt-2.5 border-t border-line pt-2.5">
          <RejectReason
            question="Why reject these? One reason covers every selected lesson; it is kept on each."
            confirmLabel={`Reject ${plural(count, 'lesson')}`}
            onCancel={() => setRejecting(false)}
            onConfirm={(reason) => {
              setRejecting(false);
              onReject(reason);
            }}
          />
        </div>
      ) : null}
    </div>
  );
};
