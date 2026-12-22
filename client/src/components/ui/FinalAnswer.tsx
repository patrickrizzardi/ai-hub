import type { ReactElement, ReactNode } from 'react';

import { formatTokens } from '@/lib/tokens';

import { CopyButton } from './CopyButton';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { Tooltip } from './Tooltip';

interface FinalAnswerProps {
  /** The answer as the agent wrote it, in markdown. */
  readonly source: string;
  /** How long the turn took, as shown: "18s". Left out where the turn's figure is not known. */
  readonly duration?: string;
  /** Tokens the turn used. Left out where not known. */
  readonly tokens?: number;
  /** What the turn cost, as shown: "$0.06". Left out where not known. */
  readonly cost?: string;
  readonly reactions?: ReactNode;
  readonly reactionStatus?: ReactNode;
}

/**
 * The turn's result, drawn once the turn has ended: full typography, then a footer that marks it final and gives the turn's
 * time, tokens and cost (each only when known), with Copy for the markdown source.
 */
export const FinalAnswer = ({
  source,
  duration,
  tokens,
  cost,
  reactions,
  reactionStatus,
}: FinalAnswerProps): ReactElement => (
  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5 pl-6">
    <Markdown source={source} size="chat" />
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 pt-0.5 font-mono text-small leading-none text-faint">
      <span className="flex items-center gap-1 font-sans text-ok">
        <Icon name="check" size={13} />
        Final answer
      </span>
      {duration === undefined ? null : (
        <Tooltip content="How long the turn took, from the message to this answer.">
          <span tabIndex={0}>{duration}</span>
        </Tooltip>
      )}
      {tokens === undefined ? null : (
        <Tooltip content="Tokens the model read and wrote in this turn, cached input included.">
          <span tabIndex={0}>{formatTokens(tokens)} tokens</span>
        </Tooltip>
      )}
      {cost === undefined ? null : <span>{cost}</span>}
      <span className="font-sans">
        <CopyButton text={source} look="text" />
      </span>
      {reactions}
    </div>
    {reactionStatus}
  </div>
);
