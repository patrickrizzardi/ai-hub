import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';

import { Link } from 'react-router';
import { Button } from '@/components/ui/Button';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { SearchBox } from '@/components/ui/SearchBox';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';
import type { HostCommandShow, HostCommandSummary } from '@shared/validation/HostCommand';
import {
  hostCommandEventKinds,
  hostCommandLevels,
  hostCommandStatuses,
} from '@shared/validation/HostCommand';

import { useAgents } from '../../library/api/queries';
import { useHostCommands } from '../api/queries';
import type { ServerRow } from '../api/types';
import type { CommandFilters } from '../logic/commandLog';
import {
  commandText,
  eventSentence,
  eventWords,
  filterCommands,
  filtersActive,
  noFilters,
  startedLabel,
  statusWords,
} from '../logic/commandLog';
import { neutraliseTerminalText } from '../logic/terminal';
import { CommandOutput } from './CommandOutput';
import { EventMark, LevelMark, StatusMark } from './CommandMarks';

/** Time, level, agent · server, command, reason, status, exit, Show; the phone stacks them. */
const columns =
  'sm:grid-cols-[74px_64px_minmax(110px,0.9fr)_minmax(160px,1.5fr)_minmax(130px,1.2fr)_118px_38px_54px]';

const any = 'any';

const Empty = ({
  title,
  children,
  action,
}: {
  readonly title: string;
  readonly children: string;
  readonly action?: ReactElement;
}): ReactElement => (
  <div className="grid justify-items-start gap-1.5 border-t border-line px-3.5 py-5">
    <b className="text-row font-medium">{title}</b>
    <p className="m-0 max-w-[60ch] text-label leading-normal text-prose">{children}</p>
    {action}
  </div>
);

/** Dim without an exit code, plain for 0, red for a failure. */
const exitLook = (exitCode: number | null): string | undefined => {
  if (exitCode === null) {
    return 'text-dim';
  }
  return exitCode === 0 ? undefined : 'text-crit';
};

/** An access event (a request and what became of it): a recessed row with a sentence, no exit and no output. */
const EventRow = ({
  row,
  agent,
  now,
}: {
  readonly row: HostCommandSummary;
  readonly agent: string;
  readonly now: number;
}): ReactElement | null => {
  if (row.eventKind === null) {
    return null;
  }
  const decision =
    row.eventKind === 'approved' || row.eventKind === 'rejected' || row.eventKind === 'refused';
  const { lead, rest } = eventSentence(row, agent);
  return (
    <div
      role="row"
      className={cx(
        'grid min-h-9 items-center gap-x-2.5 gap-y-1.5 border-t border-line bg-rail px-3.5 py-2 text-label',
        columns,
      )}
    >
      <span role="cell" className="font-mono text-small text-prose">
        {startedLabel(row.startedAt, now)}
      </span>
      <span role="cell" className="font-mono text-micro text-dim">
        —
      </span>
      <span role="cell" className="min-w-0">
        <b className="block text-label font-medium [overflow-wrap:anywhere]">
          {decision ? 'You' : agent}
        </b>
      </span>
      <span
        role="cell"
        className="min-w-0 text-label leading-[1.45] [overflow-wrap:anywhere] text-prose sm:col-span-2"
      >
        <span className="mr-1.5 rounded-chip border border-dashed border-line-strong px-1 py-0.5 font-mono text-micro text-dim">
          access
        </span>
        <b className="font-medium text-fg">{lead}</b>
        {rest}
      </span>
      <span role="cell">
        <EventMark kind={row.eventKind} />
      </span>
      <span role="cell" />
      <span role="cell">
        <Link
          to="/inbox"
          className="text-small text-acc underline decoration-acc-dash underline-offset-2"
        >
          View
        </Link>
      </span>
    </div>
  );
};

const Row = ({
  row,
  who,
  open,
  onToggle,
  now,
}: {
  readonly row: HostCommandSummary;
  readonly who: { readonly agent: string; readonly server: string };
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly now: number;
}): ReactElement => (
  <>
    <div
      role="row"
      className={cx(
        'grid min-h-10 items-center gap-x-2.5 gap-y-1.5 border-t border-line px-3.5 py-2 text-label',
        columns,
        open && 'bg-hover shadow-[inset_2px_0_var(--color-acc)]',
      )}
    >
      <span role="cell" className="font-mono text-small text-prose">
        {startedLabel(row.startedAt, now)}
      </span>
      <span role="cell">
        <LevelMark level={row.level} />
      </span>
      <span role="cell" className="min-w-0">
        <b className="block text-label font-medium [overflow-wrap:anywhere]">{who.agent}</b>
        <small className="font-mono text-meta text-dim">{who.server}</small>
      </span>
      <span
        role="cell"
        className="line-clamp-2 font-mono text-small leading-[1.4] [overflow-wrap:anywhere]"
      >
        {row.probe === null ? null : <span className="text-dim">probe </span>}
        {row.detached ? <span className="text-dim">detached </span> : null}
        {commandText(row)}
      </span>
      <span role="cell" className="line-clamp-2 leading-[1.4] text-prose">
        {neutraliseTerminalText(row.reason ?? '')}
      </span>
      <span role="cell">
        <StatusMark status={row.status} />
      </span>
      <span
        role="cell"
        className={cx('font-mono text-small sm:text-right', exitLook(row.exitCode))}
      >
        <span className="sm:hidden">exit </span>
        {row.exitCode ?? '—'}
      </span>
      <span role="cell">
        <Button
          variant="secondary"
          size="sm"
          aria-expanded={open}
          aria-label={`${open ? 'Hide' : 'Show'} the output of ${commandText(row)}`}
          className="max-sm:min-h-11 max-sm:w-full"
          onClick={onToggle}
        >
          {open ? 'Hide' : 'Show'}
        </Button>
      </span>
    </div>
    {open ? <CommandOutput row={row} now={now} /> : null}
  </>
);

/**
 * The command log (1g), in the SSH card the way Services shows an instance's log: rows that open on
 * a captioned code block. The hub lists newest first, a page at a time, without output; a row's
 * output is read when it is opened. Filters narrow the rows read so far (the hub's list takes only a
 * page cursor), so a filter with older pages unread says so. A command that begins while the log
 * is read waits behind "N new entries" so the table never jumps; one already shown updates in place.
 */
export const CommandLog = ({
  servers,
}: {
  readonly servers: ReadonlyArray<ServerRow>;
}): ReactElement => {
  const [show, setShow] = useState<HostCommandShow>('all');
  const commands = useHostCommands(show);
  const agents = useAgents();
  const now = useNow();
  const [filters, setFilters] = useState<CommandFilters>(noFilters);
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const rows = commands.data?.pages.flatMap((page) => page.commands) ?? [];
  const newestId = rows.reduce((newest, row) => Math.max(newest, row.id), 0);
  // the newest row the user has been shown; later ones wait behind the "new entries" button
  const [seenUpTo, setSeenUpTo] = useState<number | null>(null);
  useEffect(() => {
    if (seenUpTo === null && commands.data !== undefined) {
      setSeenUpTo(newestId);
    }
  }, [seenUpTo, commands.data, newestId]);
  const held = rows.filter((row) => seenUpTo !== null && row.id > seenUpTo);
  const shown = rows.filter((row) => seenUpTo === null || row.id <= seenUpTo);

  const agentName = (agentId: number | null): string => {
    if (agentId === null) {
      return 'deleted agent';
    }
    return agents.data?.find((agent) => agent.id === agentId)?.name ?? `agent #${agentId}`;
  };
  const serverName = (serverId: number | null): string =>
    serverId === null
      ? 'no server'
      : (servers.find((server) => server.id === serverId)?.name ?? 'deleted server');
  const visible = filterCommands(shown, filters, agentName);
  const filtered = filtersActive(filters);
  const update = (change: Partial<CommandFilters>): void =>
    setFilters((previous) => ({ ...previous, ...change }));

  const serverOptions: Array<SelectOption> = [
    { value: any, label: 'any' },
    ...servers.map((server) => ({ value: String(server.id), label: server.name })),
  ];
  const agentIds = [...new Set(rows.flatMap((row) => (row.agentId === null ? [] : [row.agentId])))];
  const agentOptions: Array<SelectOption> = [
    { value: any, label: 'any' },
    ...agentIds.map((id) => ({ value: String(id), label: agentName(id) })),
  ];
  const pick = (value: string): number | 'any' => (value === any ? any : Number(value));

  const renderTable = (): ReactElement => {
    if (commands.isPending) {
      return (
        <div
          role="status"
          aria-label="Loading the command log"
          className="grid gap-3.5 border-t border-line px-3.5 py-3.5"
        >
          {[56, 96].map((width) => (
            <div
              key={width}
              className="h-2.5 rounded-chip bg-surface-3"
              style={{ width: width * 2 }}
            />
          ))}
        </div>
      );
    }
    if (commands.isError && commands.data === undefined) {
      return (
        <div className="border-t border-line px-3.5 py-3">
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2.5 rounded-control bg-crit-wash px-3 py-2.5 text-label text-prose ring-1 ring-crit-edge ring-inset"
          >
            <span className="min-w-[240px] flex-1">
              <b className="font-medium text-fg">Couldn’t load the command log.</b> The hub answered
              “{describeFailure(commands.error).message}”. Commands are still being logged.
            </span>
            <Button variant="secondary" size="sm" onClick={() => inBackground(commands.refetch())}>
              Retry
            </Button>
          </div>
        </div>
      );
    }
    if (rows.length === 0) {
      return (
        <Empty title="No commands yet">
          When an agent runs a probe or command on one of your servers, it lands here with its
          reason, status and scrubbed output.
        </Empty>
      );
    }
    if (visible.length === 0) {
      return (
        <Empty
          title="No entries match"
          action={
            <Button variant="secondary" size="sm" onClick={() => setFilters(noFilters)}>
              Clear filters
            </Button>
          }
        >
          {commands.hasNextPage
            ? `None of the ${shown.length} entries read so far match. Older ones may; load them below.`
            : 'No entry matches these filters.'}
        </Empty>
      );
    }
    return (
      <div role="table" aria-label="Command log">
        <div
          role="row"
          className={cx(
            'hidden h-[30px] items-center gap-x-2.5 border-t border-line px-3.5 text-meta font-medium text-dim sm:grid',
            columns,
          )}
        >
          <span role="columnheader">Time ↓</span>
          <span role="columnheader">Level</span>
          <span role="columnheader">Agent · server</span>
          <span role="columnheader">Probe or command</span>
          <span role="columnheader">Reason</span>
          <span role="columnheader">Status</span>
          <span role="columnheader" className="text-right">
            Exit
          </span>
          <span role="columnheader" className="sr-only">
            Show
          </span>
        </div>
        {visible.map((row) =>
          row.eventKind === null ? (
            <Row
              key={row.id}
              row={row}
              who={{ agent: agentName(row.agentId), server: serverName(row.serverId) }}
              open={opened.has(row.id)}
              now={now}
              onToggle={() =>
                setOpened((previous) => {
                  const next = new Set(previous);
                  if (!next.delete(row.id)) {
                    next.add(row.id);
                  }
                  return next;
                })
              }
            />
          ) : (
            <EventRow key={row.id} row={row} agent={agentName(row.agentId)} now={now} />
          ),
        )}
      </div>
    );
  };

  const selectors: ReadonlyArray<{ label: string; element: ReactElement }> = [
    {
      label: 'Server',
      element: (
        <Select
          look="compact"
          lead="Server"
          aria-label="Filter by server"
          options={serverOptions}
          value={String(filters.serverId)}
          onValueChange={(value) => update({ serverId: pick(value) })}
        />
      ),
    },
    {
      label: 'Agent',
      element: (
        <Select
          look="compact"
          lead="Agent"
          aria-label="Filter by agent"
          options={agentOptions}
          value={String(filters.agentId)}
          onValueChange={(value) => update({ agentId: pick(value) })}
        />
      ),
    },
    {
      label: 'Level',
      element: (
        <Select
          look="compact"
          lead="Level"
          aria-label="Filter by level"
          options={[any, ...hostCommandLevels].map((value) => ({ value, label: value }))}
          value={filters.level}
          onValueChange={(value) => update({ level: value as CommandFilters['level'] })}
        />
      ),
    },
    {
      label: 'Show',
      element: (
        <Select
          look="compact"
          lead="Show"
          aria-label="Show commands, requests or both"
          options={[
            { value: 'all', label: 'commands and requests' },
            { value: 'commands', label: 'commands only' },
            { value: 'requests', label: 'requests only' },
          ]}
          value={show}
          onValueChange={(value) => setShow(value as HostCommandShow)}
        />
      ),
    },
    {
      label: 'Status',
      element: (
        <Select
          look="compact"
          lead="Status"
          aria-label="Filter by status"
          options={[
            { value: any, label: any },
            ...hostCommandStatuses.map((value) => ({ value, label: statusWords[value] })),
            ...hostCommandEventKinds.map((value) => ({ value, label: eventWords[value] })),
          ]}
          value={filters.status}
          onValueChange={(value) => update({ status: value as CommandFilters['status'] })}
        />
      ),
    },
  ];
  return (
    <div id="command-log">
      <div className="grid gap-2.5 border-t border-line px-3.5 pt-3 pb-2.5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h3 className="m-0 text-label leading-[1.3] font-medium text-dim">Command log</h3>
          <span className="text-small leading-[1.4] text-dim">
            Every probe and command agents ran on your servers, newest first. Output is scrubbed of
            secrets before it is stored.
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox
            aria-label="Search the command log"
            placeholder="Search command, reason, agent"
            value={filters.search}
            onValueChange={(search) => update({ search })}
            className="min-w-[200px] flex-1"
          />
          {selectors.map(({ label, element }) => (
            <span key={label}>{element}</span>
          ))}
        </div>
        {held.length === 0 ? null : (
          <div>
            <Button variant="secondary" size="sm" onClick={() => setSeenUpTo(newestId)}>
              ↑ {held.length} new {held.length === 1 ? 'entry' : 'entries'} · show
            </Button>
          </div>
        )}
      </div>
      {renderTable()}
      {commands.hasNextPage || (filtered && rows.length > 0) ? (
        <div className="flex flex-wrap items-center gap-2.5 border-t border-line px-3.5 py-2 font-mono text-small text-dim">
          <span>
            {visible.length === shown.length
              ? `${shown.length} entries`
              : `${visible.length} of ${shown.length} entries read`}
          </span>
          <span className="flex-1" />
          {commands.hasNextPage ? (
            <Button
              variant="secondary"
              size="sm"
              aria-disabled={commands.isFetchingNextPage}
              className="max-sm:min-h-11"
              onClick={() => {
                if (!commands.isFetchingNextPage) {
                  inBackground(commands.fetchNextPage());
                }
              }}
            >
              {commands.isFetchingNextPage ? 'Loading…' : 'Show older entries'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
