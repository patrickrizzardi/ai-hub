import type { CSSProperties, ReactElement } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import type { lineLabel } from './sessionTrees';

export type LineChipKind = NonNullable<ReturnType<typeof lineLabel>>;

const chips: Record<LineChipKind, { text: string; tip: string; tone: string }> = {
  question: {
    text: '? question',
    tip: 'The session asked its delegator a question and waits for the answer.',
    tone: 'text-acc ring-acc/35',
  },
  backBrief: {
    text: 'back brief',
    tip: 'The session sent a startup back brief and waits for approval.',
    tone: 'text-warn ring-warn/40',
  },
  failed: {
    text: '✕ failed',
    tip: 'The session ended with an error and sent a failure debrief up.',
    tone: 'text-crit ring-crit/40',
  },
};

/** A small label on a line that says what the session at its end is waiting on, or how it ended. */
export const LineChip = ({
  kind,
  at,
  placed = true,
}: {
  readonly kind: LineChipKind;
  /** Where it sits in the world, centred on this point; omitted when drawn in the page's flow. */
  readonly at?: { readonly x: number; readonly y: number };
  readonly placed?: boolean;
}): ReactElement => {
  const chip = chips[kind];
  const style: CSSProperties | undefined = at === undefined ? undefined : { left: at.x, top: at.y };
  return (
    <Tooltip content={chip.tip}>
      <span
        tabIndex={0}
        data-line-chip={kind}
        style={style}
        className={cx(
          'rounded-chip bg-region px-1.5 py-[3px] font-mono text-[10.5px] leading-none font-medium ring-1 ring-inset',
          placed && 'absolute z-[4] -translate-x-1/2 -translate-y-1/2',
          chip.tone,
        )}
      >
        {chip.text}
      </span>
    </Tooltip>
  );
};
