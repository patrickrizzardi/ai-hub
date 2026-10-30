import type { ReactElement } from 'react';

import { formatTokens } from '@/lib/tokens';

import { CopyButton } from './CopyButton';
import { Icon } from './Icon';
import { Markdown } from './Markdown';

interface FinalAnswerProps {
  /** The answer as the agent wrote it, in markdown. */
  readonly source: string;
  /** How long the turn took, as shown: "18s". */
  readonly duration: string;
  /** Tokens the turn used. */
  readonly tokens: number;
  /** What the turn cost, as shown: "$0.06". */
  readonly cost: string;
}

/**
 * The turn's result: full typography, then a footer that marks it final and gives the turn's
 * time, tokens and cost, with Copy for the markdown source.
 */
export const FinalAnswer = ({ source, duration, tokens, cost }: FinalAnswerProps): ReactElement => (
  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5 pl-6">
    <Markdown source={source} />
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 pt-0.5 font-mono text-small leading-none text-faint">
      <span className="flex items-center gap-1 font-sans text-ok">
        <Icon name="check" size={13} />
        Final answer
      </span>
      <span>{duration}</span>
      <span>{formatTokens(tokens)} tokens</span>
      <span>{cost}</span>
      <span className="font-sans">
        <CopyButton text={source} look="text" />
      </span>
    </div>
  </div>
);
