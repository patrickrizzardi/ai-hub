import type {
  HostCommandEventKind,
  HostCommandLevel,
  HostCommandStatus,
  HostCommandSummary,
} from '@shared/validation/HostCommand';

import type { SshUntil } from '@shared/validation/SshUntil';

import { assertNever } from '@/lib/assertNever';

import { accessWords } from './accessRequest';
import { neutraliseTerminalText } from './terminal';
import { untilWords } from './until';

/** The log's filters; 'any' leaves one off. Applied to the rows read so far: the hub's list takes only a page cursor. */
export interface CommandFilters {
  readonly search: string;
  readonly serverId: number | 'any';
  readonly agentId: number | 'any';
  readonly level: HostCommandLevel | 'any';
  /** A command's status, or the kind of an access event (requested, approved, …). */
  readonly status: HostCommandStatus | HostCommandEventKind | 'any';
}

export const noFilters: CommandFilters = {
  search: '',
  serverId: 'any',
  agentId: 'any',
  level: 'any',
  status: 'any',
};

export const filtersActive = (filters: CommandFilters): boolean =>
  JSON.stringify(filters) !== JSON.stringify(noFilters);

/** What a row shows as its command: the probe's name or the command text, neutralised for display. */
export const commandText = (row: HostCommandSummary): string =>
  neutraliseTerminalText(row.command ?? row.probe ?? '');

/**
 * The rows that pass every filter. The search looks in the command or probe, the reason and the
 * agent's name, ignoring case. O(rows × text) time.
 */
export const filterCommands = (
  rows: ReadonlyArray<HostCommandSummary>,
  filters: CommandFilters,
  agentName: (agentId: number | null) => string,
): Array<HostCommandSummary> => {
  const needle = filters.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (filters.serverId !== 'any' && row.serverId !== filters.serverId) {
      return false;
    }
    if (filters.agentId !== 'any' && row.agentId !== filters.agentId) {
      return false;
    }
    if (filters.level !== 'any' && row.level !== filters.level) {
      return false;
    }
    if (filters.status !== 'any' && (row.eventKind ?? row.status) !== filters.status) {
      return false;
    }
    if (needle === '') {
      return true;
    }
    const haystack = [
      commandText(row),
      neutraliseTerminalText(row.reason ?? ''),
      agentName(row.agentId),
    ];
    return haystack.some((text) => text.toLowerCase().includes(needle));
  });
};

export const eventWords: Record<HostCommandEventKind, string> = {
  requested: 'requested',
  replaced: 'replaced',
  approved: 'approved',
  rejected: 'rejected',
  withdrawn: 'withdrawn',
  refused: 'not granted',
};

/** "for 4 hours", "with no limit", "until card #12 is done": the time an access event is about; unknown when it was never kept. */
const spanOf = (until: SshUntil | null): string =>
  until === null ? 'for a time that was not kept' : untilWords(until);

/** "SSH admin access", or "SSH access" for an event written before the level was kept. */
const accessOf = (level: HostCommandSummary['accessLevel']): string =>
  level === null ? 'SSH access' : accessWords(level);

/**
 * The sentence an access event row says, in two parts: the bold lead and what follows. The agent is
 * the one that asked, whatever the event; the owner decides. The agent's reason, the owner's note
 * or the cause comes from `reason`, neutralised like every text a server or agent supplied. An
 * approval the owner changed says what was granted and what the agent asked for.
 */
export const eventSentence = (
  row: HostCommandSummary,
  agent: string,
): { readonly lead: string; readonly rest: string } => {
  const span = spanOf(row.accessUntil);
  const access = accessOf(row.accessLevel);
  const reason = neutraliseTerminalText(row.reason ?? '');
  const quoted = reason === '' ? '' : `: “${reason}”`;
  switch (row.eventKind) {
    case 'requested':
      return { lead: 'Asked', rest: ` for ${access} ${span}${quoted}` };
    case 'replaced':
      return { lead: 'Replaced', rest: ` its request for ${access} ${span} with a newer one.` };
    case 'approved': {
      const asked =
        row.accessAskedUntil === null
          ? ''
          : ` (it asked for access ${spanOf(row.accessAskedUntil)})`;
      return { lead: 'Approved', rest: ` ${access} ${span} for ${agent}${asked}${quoted}` };
    }
    case 'rejected':
      return {
        lead: 'Rejected',
        rest: ` ${agent}’s request for ${access} ${span}.${reason === '' ? ' No note.' : ` Note: “${reason}”`}`,
      };
    case 'withdrawn':
      return { lead: 'Withdrawn', rest: ` ${agent}’s request for ${access} ${span}${quoted}` };
    case 'refused':
      return { lead: 'Not granted', rest: ` ${access} ${span} for ${agent}${quoted}` };
    case null:
      return { lead: '', rest: '' };
    default:
      return assertNever(row.eventKind);
  }
};

export const statusWords: Record<HostCommandStatus, string> = {
  running: 'running',
  done: 'done',
  failed: 'failed',
  interrupted: 'interrupted',
  detachedPending: 'detached, pending',
};

const pad = (value: number): string => String(value).padStart(2, '0');

/** "14:39:12" for today, "12 Nov 14:39" for another day, in the browser's time zone. */
export const startedLabel = (iso: string, now: number): string => {
  const date = new Date(iso);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === new Date(now).toDateString()) {
    return `${clock}:${pad(date.getSeconds())}`;
  }
  return `${date.getDate()} ${date.toLocaleString('en-GB', { month: 'short' })} ${clock}`;
};

/** "took 3.8 s" / "took 2m 05s": how long a finished command ran; null while it has not ended. */
export const tookLabel = (startedAt: string, finishedAt: string | null): string | null => {
  if (finishedAt === null) {
    return null;
  }
  const ms = Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt));
  if (ms < 60_000) {
    return `took ${(ms / 1000).toFixed(1)} s`;
  }
  const seconds = Math.round(ms / 1000);
  return `took ${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`;
};
