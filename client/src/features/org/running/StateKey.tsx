import type { ReactElement, ReactNode } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';

import { MessageSwatch, TIP_MESSAGE } from '../LineKey';
import { stateInfo } from './runStates';
import { SessionGlyph } from './SessionGlyph';
import { StaleMark } from './SessionNode';
import type { RunState } from './sessionTrees';

const item = 'inline-flex cursor-help items-center gap-1.5 whitespace-nowrap';
const label =
  'min-w-[52px] text-micro font-medium tracking-[0.06em] text-faint uppercase not-italic';

const StateItem = ({
  state,
  name,
}: {
  readonly state: RunState;
  readonly name?: string;
}): ReactElement => (
  <Tooltip content={stateInfo[state].tip}>
    <span tabIndex={0} className={item}>
      <SessionGlyph state={state} />
      {name ?? stateInfo[state].label}
    </span>
  </Tooltip>
);

const Row = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">{children}</div>
);

/** The key under the Running canvas: each state's mark, then each outcome's, then what a line carries. */
export const StateKey = (): ReactElement => (
  <div className="flex flex-none flex-col gap-1.5 border-t border-line bg-rail px-3 py-[9px] text-small text-dim">
    <Row>
      <em className={label}>State</em>
      {(['run', 'need', 'wait', 'idle'] as const).map((state) => (
        <StateItem key={state} state={state} />
      ))}
      <em className={`${label} ml-2.5`}>Outcome</em>
      {(['done', 'fail', 'stall'] as const).map((state) => (
        <StateItem key={state} state={state} />
      ))}
      <Tooltip content="Grey: ended without finishing, because you stopped it or it was interrupted.">
        <span tabIndex={0} className={item}>
          <SessionGlyph state="stop" />
          Stopped / Interrupted
        </span>
      </Tooltip>
    </Row>
    <Row>
      <em className={label}>Lines</em>
      <Tooltip content={TIP_MESSAGE}>
        <span tabIndex={0} className={item}>
          <MessageSwatch />
          Message
        </span>
      </Tooltip>
      <Tooltip content="The chart or its rules changed after this session started; it keeps the text it started with.">
        <span tabIndex={0} className={item}>
          <span className="inline-grid text-dim">
            <StaleMark size={12} />
          </span>
          Prompt outdated
        </span>
      </Tooltip>
    </Row>
  </div>
);
