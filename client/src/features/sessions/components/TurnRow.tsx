import { plural } from '@/lib/words';
import type { ReactElement } from 'react';

import { EventRow } from '@/components/ui/EventRow';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { formatClockTime } from '@/lib/duration';

import type { TurnSummary } from '../logic/turns';

interface TurnRowProps {
  readonly turn: TurnSummary;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

const toolsWord = (tools: number): string => plural(tools, 'tool');

const Words = ({ turn }: { readonly turn: TurnSummary }): ReactElement => {
  switch (turn.state) {
    case 'running':
      return (
        <span className="flex min-w-0 items-center gap-2 font-mono text-label text-acc-2">
          <Spinner size={10} label="Running" />
          <span className="truncate">{turn.step === undefined ? 'working' : `▸ ${turn.step}`}</span>
        </span>
      );
    case 'failed':
      return (
        <span className="flex min-w-0 items-center gap-2 font-sans text-ui">
          <span className="flex flex-none items-center gap-1 text-crit">
            <Icon name="close" size={12} /> Failed
          </span>
          <span className="truncate text-prose">{turn.failure ?? turn.preview}</span>
        </span>
      );
    case 'stopped':
      return (
        <span className="flex min-w-0 items-center gap-2 font-sans text-ui">
          <span className="flex-none text-stopped">■ Stopped</span>
          <span className="truncate text-prose">{turn.preview}</span>
        </span>
      );
    case 'done':
      return <span className="font-sans text-ui text-prose">{turn.preview}</span>;
    default:
      return <span />;
  }
};

export const TurnRow = ({ turn, open, onOpenChange }: TurnRowProps): ReactElement => {
  const at = turn.startedAt === undefined ? '' : formatClockTime(turn.startedAt);
  return (
    <EventRow
      icon={<Icon name={turn.fromHub ? 'hub' : 'user'} size={14} />}
      name={
        <span className="rounded-chip bg-surface-3 px-1.5 py-[3px] text-small leading-none font-medium text-dim">
          {turn.from}
        </span>
      }
      detail={<Words turn={turn} />}
      trailing={
        <span className="flex-none font-mono text-small text-dim">
          {[toolsWord(turn.tools), at].filter((figure) => figure !== '').join(' · ')}
        </span>
      }
      open={open}
      onOpenChange={onOpenChange}
      lineClassName={open ? 'min-h-8 bg-surface-2 max-sm:min-h-11' : 'min-h-8 max-sm:min-h-11'}
    />
  );
};
