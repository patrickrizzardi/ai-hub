import type { ReactElement } from 'react';

import { Checkbox } from '@/components/ui/Checkbox';
import { cx } from '@/lib/cx';
import { formatElapsed } from '@/lib/duration';

import type { ControlNames } from '../api/useControlNames';
import type { LossChip, TrackedRow } from '../logic/dialogModel';
import {
  canLetFinish,
  isLongRunning,
  killChips,
  runningForMs,
  stopChips,
  waitingOnCount,
} from '../logic/dialogModel';
import { waitingText } from '../logic/dialogText';
import { holdTitle } from '../logic/holds';

/* The columns of the approved table; on a phone each row is a card of the same cells. */
const columns =
  'sm:grid-cols-[minmax(0,210px)_minmax(0,1fr)_52px_minmax(0,1fr)_132px] max-sm:grid-cols-[minmax(0,1fr)_auto]';

const chipTones: Record<LossChip['tone'], string> = {
  warn: 'bg-warn-soft text-warn',
  crit: 'bg-crit-soft text-crit',
  mute: 'bg-surface-3 text-dim',
};

const Chips = ({ chips }: { readonly chips: ReadonlyArray<LossChip> }): ReactElement | null =>
  chips.length === 0 ? null : (
    <span className="flex flex-wrap gap-1">
      {chips.map((chip) => (
        <span
          key={chip.text}
          className={cx(
            'rounded-chip px-1.5 py-[3px] text-meta leading-none whitespace-nowrap',
            chipTones[chip.tone],
          )}
        >
          {chip.text}
        </span>
      ))}
    </span>
  );

interface ControlsRowsProps {
  readonly verb: 'stop' | 'kill';
  readonly rows: ReadonlyArray<TrackedRow>;
  /** The ids ticked "Let this finish". */
  readonly ticked: ReadonlySet<string>;
  readonly onTick: (sessionId: string, on: boolean) => void;
  readonly onTickAll: (on: boolean) => void;
  /** Local now (ms) and the local clock minus the server's, for the running clocks. */
  readonly now: number;
  readonly skew: number;
  readonly names: ControlNames;
}

const tickAllStateOf = (ticked: number, letable: number): boolean | 'indeterminate' => {
  if (ticked === 0) return false;
  return ticked === letable ? true : 'indeterminate';
};

const columnHead = 'font-mono text-micro leading-none font-medium text-dim';

/**
 * The live list of the Stop and Kill dialogs: each agent the verb would reach, what it runs now and for
 * how long, what would be lost, and "Let this finish". A row whose turn ended while the dialog was
 * open dims and keeps its place. New rows and new tool calls flash. A polite live region reads added
 * rows and finished turns; the clocks are timers, which are never announced.
 */
export const ControlsRows = ({
  verb,
  rows,
  ticked,
  onTick,
  onTickAll,
  now,
  skew,
  names,
}: ControlsRowsProps): ReactElement => {
  const letable = rows.filter(canLetFinish);
  const tickedLetable = letable.filter((row) => ticked.has(row.session.sessionId));
  const allState = tickAllStateOf(tickedLetable.length, letable.length);
  const lostHead = verb === 'stop' ? 'Lost if stopped now' : 'Lost if killed';
  const sessions = rows.map((row) => row.session);
  return (
    <div role="table" aria-label={verb === 'stop' ? 'Agents to stop' : 'Agents to kill'}>
      <div
        role="row"
        className={cx(
          'sticky top-0 z-[1] grid items-center gap-x-3 border-b border-line bg-surface-2 px-[18px] py-[9px] max-sm:hidden',
          columns,
        )}
      >
        <span role="columnheader" className={columnHead}>
          Agent
        </span>
        <span role="columnheader" className={columnHead}>
          Running now
        </span>
        <span role="columnheader" className={cx(columnHead, 'text-right')}>
          For
        </span>
        <span role="columnheader" className={columnHead}>
          {lostHead}
        </span>
        <span role="columnheader" className="flex items-center">
          {letable.length > 1 ? (
            <label className={cx(columnHead, 'flex cursor-pointer items-center gap-2')}>
              <Checkbox
                checked={allState}
                onCheckedChange={(on) => onTickAll(on)}
                aria-label="Let all finish"
              />
              Let all finish
            </label>
          ) : null}
        </span>
      </div>
      <div role="rowgroup" aria-live="polite" aria-relevant="additions">
        {rows.map((row) => (
          <Row
            key={row.session.sessionId}
            verb={verb}
            row={row}
            ticked={ticked.has(row.session.sessionId)}
            onTick={(on) => onTick(row.session.sessionId, on)}
            now={now}
            skew={skew}
            names={names}
            waitingOn={waitingOnCount(sessions, row.session)}
          />
        ))}
      </div>
    </div>
  );
};

const idleLabelOf = (session: TrackedRow['session']): string => {
  if (session.state === 'running') return 'Writing its reply';
  return session.hold === null ? 'Idle' : 'Held';
};

/** A hub tool reads by its own name: "wait_for_agents", not the CLI's "mcp__hub__wait_for_agents". */
const toolNameOf = (name: string): string => name.replace(/^mcp__hub__/, '');

const capitalised = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** What the agent runs now: its tool call (a new one flashes), or why it has none. */
const CallCell = ({
  row,
  waitingOn,
}: {
  readonly row: TrackedRow;
  readonly waitingOn: number;
}): ReactElement => {
  const { session, finished } = row;
  const { toolCall } = session;
  if (finished) {
    return (
      <span className="font-mono text-small text-dim">
        Finished its turn · nothing to interrupt
      </span>
    );
  }
  if (session.state === 'waiting') {
    // blocked in wait_for_agents or on an answer: nothing is running, whatever call is open
    return (
      <span className="font-mono text-small leading-[1.4] text-dim">
        {capitalised(waitingText(waitingOn))}
      </span>
    );
  }
  if (toolCall === null) {
    return (
      <span className="font-mono text-small leading-[1.4] text-dim">{idleLabelOf(session)}</span>
    );
  }
  return (
    <span
      key={toolCall.id}
      className="block animate-control-fresh font-mono text-small leading-[1.4] break-words text-acc-2 motion-reduce:animate-none"
    >
      <span className="font-medium text-fg">{toolNameOf(toolCall.name)}</span>
      {toolCall.label === '' ? '' : ` · ${toolCall.label}`}
    </span>
  );
};

const LostChips = ({
  chips,
  letting,
}: {
  readonly chips: ReadonlyArray<LossChip>;
  readonly letting: boolean;
}): ReactElement =>
  chips.length === 0 && letting ? (
    <span className="text-small text-dim">nothing</span>
  ) : (
    <Chips chips={chips} />
  );

/** How long the call has run; amber from a minute on, a dash when nothing runs. */
const ClockCell = ({ elapsed }: { readonly elapsed: number | null }): ReactElement => (
  <span
    role="cell"
    className={cx(
      'text-right font-mono text-label leading-[1.4] font-medium whitespace-nowrap max-sm:col-start-2 max-sm:row-start-1',
      elapsed !== null && isLongRunning(elapsed) ? 'text-warn' : 'text-fg',
    )}
  >
    {elapsed === null ? (
      '—'
    ) : (
      <span role="timer" aria-label={`Running for ${formatElapsed(elapsed)}`}>
        {formatElapsed(elapsed)}
      </span>
    )}
  </span>
);

const LetCell = ({
  row,
  ticked,
  onTick,
  name,
}: {
  readonly row: TrackedRow;
  readonly ticked: boolean;
  readonly onTick: (on: boolean) => void;
  readonly name: string;
}): ReactElement => (
  <span role="cell" className="flex min-w-0 items-center max-sm:col-span-full">
    {canLetFinish(row) ? (
      <label className="flex cursor-pointer items-center gap-2 text-label text-prose max-sm:min-h-11 max-sm:w-full max-sm:rounded-control max-sm:px-2.5 max-sm:text-ui">
        <Checkbox checked={ticked} onCheckedChange={onTick} />
        <span>
          Let this finish
          <span className="sr-only">
            {' '}
            ({name} #{row.session.agentId})
          </span>
        </span>
      </label>
    ) : (
      <span aria-hidden="true" className="text-dim max-sm:hidden">
        —
      </span>
    )}
  </span>
);

const Row = ({
  verb,
  row,
  ticked,
  onTick,
  now,
  skew,
  names,
  waitingOn,
}: {
  readonly verb: 'stop' | 'kill';
  readonly row: TrackedRow;
  readonly ticked: boolean;
  readonly onTick: (on: boolean) => void;
  readonly now: number;
  readonly skew: number;
  readonly names: ControlNames;
  /** For a waiting agent: how many agents it waits on. */
  readonly waitingOn: number;
}): ReactElement => {
  const { session, finished } = row;
  const { toolCall } = session;
  const startedAt = toolCall?.startedAt ?? session.runStartedAt;
  const elapsed =
    startedAt === null || session.state === 'waiting' ? null : runningForMs(startedAt, now, skew);
  const letting = ticked && canLetFinish(row);
  const chips = verb === 'stop' ? stopChips(session, letting) : killChips(session, letting);
  const lead = verb === 'kill' && session.pendingReports > 0 ? names.leadLabelOf(session) : null;
  const name = names.agentName(session.agentId);
  return (
    <div
      role="row"
      className={cx(
        'grid animate-control-fresh items-start gap-x-3 gap-y-1.5 border-b border-line px-[18px] py-[9px] motion-reduce:animate-none',
        columns,
        letting && 'bg-acc-wash',
        finished && 'opacity-50',
      )}
    >
      <span role="cell" className="grid min-w-0 gap-0.5 max-sm:row-start-1">
        <span className="truncate">
          <b className="text-row font-semibold">{name}</b>{' '}
          <span className="font-mono text-meta text-dim">#{session.agentId}</span>
        </span>
        <span className="truncate text-small text-dim">{names.taskOf(session.sessionId)}</span>
        {session.hold === null || verb === 'stop' ? null : (
          <span className="text-small text-warn">{holdTitle(session.hold, names.agentLabel)}</span>
        )}
      </span>
      <span role="cell" className="grid min-w-0 gap-1 max-sm:col-span-full max-sm:row-start-2">
        <CallCell row={row} waitingOn={waitingOn} />
        {letting ? (
          <span className="text-small text-acc-2">
            {verb === 'stop'
              ? 'Held when this call ends; nothing lost'
              : 'Finishes first; its output is kept'}
          </span>
        ) : null}
      </span>
      <ClockCell elapsed={finished ? null : elapsed} />
      <span role="cell" className="grid min-w-0 content-start gap-1 max-sm:col-span-full">
        {finished ? null : <LostChips chips={chips} letting={letting} />}
        {lead === null || finished ? null : (
          <span className="text-small text-dim">no report to {lead}</span>
        )}
      </span>
      <LetCell row={row} ticked={ticked} onTick={onTick} name={name} />
    </div>
  );
};
