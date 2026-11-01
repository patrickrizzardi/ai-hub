import type { ReactElement } from 'react';

import { formatTokens } from '@/lib/tokens';

import { EventRow } from './EventRow';
import { Icon } from './Icon';

interface ThinkingEventProps {
  /** How long the agent thought, as shown: "6s". Left out when not known, as for stored thinking. */
  readonly duration?: string;
  /** Left out while the count is not known, as for thinking still streaming. */
  readonly tokens?: number;
  /** The thinking as plain paragraphs. Folded, only the first shows, cut to one line. */
  readonly paragraphs: ReadonlyArray<string>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** The agent's thinking: a line with its time and tokens where known, a one-line preview, and the full text open. */
export const ThinkingEvent = ({
  duration,
  tokens,
  paragraphs,
  open,
  onOpenChange,
}: ThinkingEventProps): ReactElement => (
  <EventRow
    icon={<Icon name="bulb" size={14} />}
    name={<span className="font-medium text-acc-2">Thinking</span>}
    detail={
      <span className="font-sans text-dim">
        {[duration, tokens === undefined ? undefined : `${formatTokens(tokens)} tokens`]
          .filter((figure) => figure !== undefined)
          .join(' · ')}
      </span>
    }
    open={open}
    onOpenChange={onOpenChange}
  >
    {open ? (
      <div className="grid gap-2 pt-0.5 pr-2 pb-2.5 pl-[34px] text-body leading-[1.65] text-prose">
        {paragraphs.map((paragraph, index) => (
          // paragraphs are a fixed split of one text that never reorders, so the index is stable
          // eslint-disable-next-line react/no-array-index-key
          <p key={index} className="m-0">
            {paragraph}
          </p>
        ))}
      </div>
    ) : (
      <div className="truncate pr-2 pb-1.5 pl-[34px] text-row text-dim">{paragraphs[0]}</div>
    )}
  </EventRow>
);
