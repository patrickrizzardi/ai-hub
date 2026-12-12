import type { ReactElement } from 'react';
import { useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { ListBox, ListItem } from '@/components/ui/ListItem';
import { PanelHeader } from '@/components/ui/Panel';
import { SearchBox } from '@/components/ui/SearchBox';
import { Spinner } from '@/components/ui/Spinner';
import { StatusDot } from '@/components/ui/StatusDot';
import type { DotStatus } from '@/components/ui/StatusDot';
import { Tooltip } from '@/components/ui/Tooltip';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { formatAgo } from '@/lib/duration';
import type { SortState } from '@/lib/sort';
import { formatTokens } from '@/lib/tokens';

import { SortBar } from '../../library/components/ListParts';
import { useAccounts } from '../../secrets/api/queries';
import { sourceWords } from '../../secrets/logic/accounts';
import type { SessionView } from '../api/types';
import type { LiveContext } from '../logic/live';
import { agentStatus } from '../logic/present';
import type { SessionChip, SessionRow } from '../logic/sessionList';
import {
  arrangeRows,
  chatRows,
  chipCount,
  defaultSessionSort,
  sessionColumns,
} from '../logic/sessionList';

const chips: ReadonlyArray<{ value: SessionChip; label: string; tip?: string }> = [
  { value: 'all', label: 'All' },
  {
    value: 'live',
    label: 'Live',
    tip: 'A run is open, an agent under it is running, or it waits on you.',
  },
  {
    value: 'failed',
    label: 'Failed',
    tip: 'Idle, and the last run failed or was stopped by the hub’s stall watchdog',
  },
  {
    value: 'idle',
    label: 'Idle',
    tip: 'No run is open, no agent under it is running, and it waits on nothing.',
  },
  {
    value: 'retired',
    label: 'Retired',
    tip: 'Sessions you set aside. They are in no other filter; sending one a message brings it back.',
  },
];

/**
 * The colour and words of a row's dot, one per meaning: needs you, paused, stopped, waiting on an
 * agent, running, failed, idle. A hold (`pause` paused) reads from `hold.stopped`: a Stop is a pause
 * that interrupted the step first. A killed session carries no hold, so it stays idle.
 */
const dotFor = (session: SessionView): { status: DotStatus; label: string; pulse: boolean } => {
  const status = agentStatus(session);
  if (status === 'waiting' || session.ownerWait !== null) {
    return { status: 'warn', label: 'waiting for an answer', pulse: true };
  }
  if (session.pause === 'paused') {
    return session.hold?.stopped === true
      ? { status: 'stopped', label: 'stopped', pulse: false }
      : { status: 'held', label: 'paused', pulse: false };
  }
  if (session.state === 'waiting') {
    return { status: 'wait', label: 'waiting on its agents', pulse: true };
  }
  if (status === 'running') {
    return { status: 'ok', label: 'running', pulse: true };
  }
  // idle itself, with an agent below it running: it waits on them, as the Live filter counts it
  if (session.agentsRunning > 0) {
    return { status: 'wait', label: 'agents under it are running', pulse: true };
  }
  if (session.replacedBySessionId !== null) {
    return { status: 'idle', label: 'handed off', pulse: false };
  }
  return status === 'failed'
    ? { status: 'crit', label: 'last run failed', pulse: false }
    : { status: 'idle', label: 'idle', pulse: false };
};

interface SessionListProps {
  readonly rows: ReadonlyArray<SessionRow>;
  readonly status: 'pending' | 'error' | 'success';
  readonly errorMessage: string;
  readonly onRetry: () => Promise<unknown>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  /** The open session's context as it streams, newer than its row until the next push. */
  readonly liveContext: { id: string; context: LiveContext } | null;
  /** A new session is being drafted: its row heads the list and replaces the selection. */
  readonly drafting: boolean;
  /** New session was pressed. */
  readonly onNew: () => void;
}

/** The row of a session that has not been started: it exists only while its panel is open. */
const DraftRow = (): ReactElement => (
  <ListItem
    title="New session"
    meta={
      <Tooltip content="Nothing is sent until you press Start session. Picking another session drops this draft.">
        <span tabIndex={0}>Not started yet</span>
      </Tooltip>
    }
    selected
  />
);

/** The tag in a row's meta for the agent it is handed to, or the one that dispatched it; null for neither. */
const relationTag = (
  handedTo: string | null,
  dispatchedBy: string | null,
): { label: string; tip: string } | null => {
  if (handedTo !== null) {
    return {
      label: `handed to ${handedTo}`,
      tip: `Handed to ${handedTo}: it can see, message, pause and stop this session. Take it back from the session’s header.`,
    };
  }
  return dispatchedBy === null
    ? null
    : {
        label: `dispatched by ${dispatchedBy}`,
        tip: `Dispatched by ${dispatchedBy}: an agent started this session. You can still open it and message it.`,
      };
};

const Rows = ({
  shown,
  selectedId,
  onSelect,
  liveContext,
  drafting,
}: {
  readonly shown: ReadonlyArray<SessionRow>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly liveContext: SessionListProps['liveContext'];
  readonly drafting: boolean;
}): ReactElement => {
  const now = useNow();
  const accounts = useAccounts();
  const fallback = accounts.data?.find((account) => account.isDefault)?.id;
  /**
   * A small tag for a session whose next turn runs on an account other than the default, at the
   * front of the meta line so a narrow list's truncation never cuts it.
   */
  const accountTag = (session: SessionView): ReactElement | null =>
    session.accountId === null ||
    session.accountName === null ||
    fallback === undefined ||
    session.accountId === fallback ? null : (
      <Badge
        size="sm"
        className="mr-1.5 align-[1px]"
        title={`Runs on ${session.accountName}, ${sourceWords[session.accountSource]}, not the default account`}
      >
        {session.accountName}
        <span className="sr-only">
          {' '}
          (runs on it, {sourceWords[session.accountSource]}, not the default account)
        </span>
      </Badge>
    );
  return (
    <ListBox aria-label="Sessions">
      {drafting ? <DraftRow /> : null}
      {shown.map(({ session, agent, project, context, handedTo, dispatchedBy }) => {
        const relation = relationTag(handedTo, dispatchedBy);
        const fill = liveContext?.id === session.id ? liveContext.context : context;
        const dot = dotFor(session);
        return (
          <ListItem
            key={session.id}
            depth={session.observes === null ? 0 : 1}
            leading={<StatusDot status={dot.status} label={dot.label} pulse={dot.pulse} />}
            title={session.title ?? 'Untitled session'}
            itemId={session.id}
            trailing={
              session.lastRunAt === null
                ? undefined
                : formatAgo(now - Date.parse(session.lastRunAt))
            }
            meta={
              relation === null ? (
                <>
                  {'· '}
                  {accountTag(session)}
                  {`${agent} · ${project}`}
                </>
              ) : (
                <>
                  {'· '}
                  {accountTag(session)}
                  {`${agent} · ${project} · `}
                  <Tooltip content={relation.tip}>
                    <span tabIndex={0} className="text-acc">
                      {relation.label}
                    </span>
                  </Tooltip>
                </>
              )
            }
            footer={
              fill === null ? undefined : (
                <span className="flex justify-between">
                  <span className="text-dim">{Math.round(fill.percent)}%</span>
                  <span>
                    {formatTokens(fill.used)} / {formatTokens(fill.max)}
                  </span>
                </span>
              )
            }
            {...(fill === null ? {} : { progress: fill.percent })}
            selected={session.id === selectedId}
            onSelect={() => onSelect(session.id)}
          />
        );
      })}
    </ListBox>
  );
};

/**
 * The list's loading, error and empty states, or null when it has rows to show. A draft is a row,
 * so with one the empty and nothing-matches states give way to it.
 */
const listStatus = (props: SessionListProps, shown: number): ReactElement | null => {
  if (props.status === 'pending') {
    return (
      <div className="grid place-items-center py-10">
        <Spinner label="Loading sessions" />
      </div>
    );
  }
  if (props.status === 'error') {
    return (
      <EmptyState
        title="The sessions could not be loaded"
        description={props.errorMessage}
        action={
          <Button variant="secondary" onClick={() => inBackground(props.onRetry())}>
            Try again
          </Button>
        }
      />
    );
  }
  if (props.drafting) {
    return null;
  }
  if (props.rows.length === 0) {
    return (
      <EmptyState
        title="No sessions yet"
        description="A session starts with your first message to an agent. It shows up here."
      />
    );
  }
  return shown === 0 ? (
    <EmptyState title="Nothing matches" description="Clear the search or pick another filter." />
  ) : null;
};

/**
 * The left list: sessions you started, with search, filter chips and a sort row. Each row reads
 * title, agent and project, how long ago, and the context line "62% · 124k / 200k" above a bottom
 * edge that fills to the same share (amber from 80%).
 */
export const SessionList = (props: SessionListProps): ReactElement => {
  const { rows, selectedId, onSelect, liveContext } = props;
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<SessionChip>('all');
  const [sort, setSort] = useState<SortState>(defaultSessionSort);
  const shown = arrangeRows(rows, search, chip, sort);
  const chats = chatRows(rows);
  const liveCount = chipCount(chats, 'live');
  const status = listStatus(props, shown.length);

  return (
    <>
      <PanelHeader
        title="Sessions"
        action={
          <>
            {liveCount > 0 ? <Badge tone="accent">{liveCount} live</Badge> : undefined}
            <Tooltip content="Start a session with one of your agents. Its first message starts the work.">
              <Button
                variant="toggle"
                size="sm"
                aria-pressed={props.drafting}
                onClick={props.onNew}
              >
                <Icon name="plus" size={13} />
                New session
              </Button>
            </Tooltip>
          </>
        }
      />
      <div className="grid flex-none grid-cols-[minmax(0,1fr)] gap-2 px-3 pb-3">
        <SearchBox
          value={search}
          onValueChange={setSearch}
          placeholder="Search"
          aria-label="Search sessions"
        />
        <div role="group" aria-label="Filter sessions" className="flex flex-wrap gap-0.5">
          {chips.map((option) => (
            <FilterChip
              key={option.value}
              pressed={chip === option.value}
              onPressedChange={() => setChip(option.value)}
              count={chipCount(chats, option.value)}
              className="px-[7px]"
              {...(option.tip === undefined ? {} : { tip: option.tip })}
            >
              {option.label}
            </FilterChip>
          ))}
        </div>
        <SortBar noun="sessions" columns={sessionColumns} sort={sort} onSortChange={setSort} />
      </div>
      {status ?? (
        <Rows
          shown={shown}
          selectedId={selectedId}
          onSelect={onSelect}
          liveContext={liveContext}
          drafting={props.drafting}
        />
      )}
    </>
  );
};
