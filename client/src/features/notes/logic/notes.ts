import type { NoteShare, NoteTrigger } from '@shared/validation/Note';
import { noteShares, noteTriggers } from '@shared/validation/Note';

import type { SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';

import type { Agent } from '../../library/api/types';
import { matchesSearch } from '../../library/logic/libraryLists';
import type { Note } from '../api/types';

/*
 * What the Notes page decides about its list, as pure functions: which notes a set of filters
 * shows, in what order, which need a look, and who a note reaches. The page only wires them to
 * the address and the screen.
 */

/** A live note nobody has read or updated for this many days needs a look (plan #14). */
export const UNCONFIRMED_DAYS = 90;

const DAY_MS = 86_400_000;

/** Whole days from `iso` to `now`; a time in the future is 0. */
export const daysSince = (iso: string, now: Date): number =>
  Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / DAY_MS));

/** Whole days from `now` to `iso`, rounded up so "in 1 d" is shown until it has passed. */
export const daysUntil = (iso: string, now: Date): number =>
  Math.max(0, Math.ceil((Date.parse(iso) - now.getTime()) / DAY_MS));

/** A live note unconfirmed for 90 days or more. An archived note reaches no session, so is never flagged. */
export const needsLook = (note: Note, now: Date): boolean =>
  note.archivedAt === null && daysSince(note.lastConfirmedAt, now) >= UNCONFIRMED_DAYS;

export type StatusFilter = 'active' | 'look' | 'archived';
export type AgentMode = 'owns' | 'receives';
/** 'every' shows all projects, 'global' only the notes of no project, a number one project's. */
export type ProjectFilter = 'every' | 'global' | number;

export interface NoteFilters {
  readonly query: string;
  readonly agentId: number | null;
  readonly agentMode: AgentMode;
  readonly project: ProjectFilter;
  readonly status: StatusFilter;
  readonly scopes: ReadonlyArray<NoteShare>;
  readonly triggers: ReadonlyArray<NoteTrigger>;
}

export const noFilters: NoteFilters = {
  query: '',
  agentId: null,
  agentMode: 'owns',
  project: 'every',
  status: 'active',
  scopes: [],
  triggers: [],
};

/** Whether a note reaches an agent: its own, one shared with a role the agent holds, or with every agent. */
export const reaches = (
  note: Pick<Note, 'agentId' | 'share' | 'roleIds'>,
  agent: Pick<Agent, 'id' | 'roleIds'>,
): boolean =>
  note.agentId === agent.id ||
  note.share === 'all' ||
  (note.share === 'role' && note.roleIds.some((roleId) => agent.roleIds.includes(roleId)));

/** The agents a note reaches, owner first, then by name. */
export const audienceOf = (note: Note, agents: ReadonlyArray<Agent>): Array<Agent> =>
  agents
    .filter((agent) => reaches(note, agent))
    .sort(
      (a, b) =>
        Number(b.id === note.agentId) - Number(a.id === note.agentId) ||
        a.name.localeCompare(b.name),
    );

/**
 * True when a note with these projects loads in a session of `projectId` (null: a session with no
 * project): a note naming no project is global and loads everywhere, any other loads only where its
 * set holds the project, as the hub's audience rule decides it.
 */
export const appliesInProject = (
  note: Pick<Note, 'projectIds'>,
  projectId: number | null,
): boolean =>
  note.projectIds.length === 0 || (projectId !== null && note.projectIds.includes(projectId));

const inProject = (note: Note, filters: NoteFilters): boolean => {
  if (filters.project === 'every') {
    return true;
  }
  if (filters.project === 'global') {
    return note.projectIds.length === 0;
  }
  // an agent's "receives" view in a project includes the global notes it loads there too
  const globalToo = filters.agentId !== null && filters.agentMode === 'receives';
  return note.projectIds.includes(filters.project) || (globalToo && note.projectIds.length === 0);
};

/** What the filters read besides the notes: the agents, an owner's name, and the moment "now" is. */
export interface FilterContext {
  readonly agents: ReadonlyArray<Agent>;
  readonly ownerName: (agentId: number) => string;
  readonly now: Date;
}

/**
 * The notes the filters show, in the order given. `ownerName` is read for the search, which covers
 * id, title, Read when line and owner. O(n) time and memory in the notes: the agent is found once.
 */
export const filterNotes = (
  notes: ReadonlyArray<Note>,
  filters: NoteFilters,
  { agents, ownerName, now }: FilterContext,
): Array<Note> => {
  const agent =
    filters.agentId === null ? undefined : agents.find((one) => one.id === filters.agentId);
  return notes.filter((note) => {
    if (filters.status === 'archived' ? note.archivedAt === null : note.archivedAt !== null) {
      return false;
    }
    if (filters.status === 'look' && !needsLook(note, now)) {
      return false;
    }
    if (filters.agentId !== null) {
      const matches =
        filters.agentMode === 'owns'
          ? note.agentId === filters.agentId
          : agent !== undefined && reaches(note, agent);
      if (!matches) {
        return false;
      }
    }
    if (!inProject(note, filters)) {
      return false;
    }
    if (filters.scopes.length > 0 && !filters.scopes.includes(note.share)) {
      return false;
    }
    if (filters.triggers.length > 0 && !filters.triggers.includes(note.trigger)) {
      return false;
    }
    return matchesSearch(
      filters.query,
      { id: note.id },
      `${note.title} ${note.readWhen} ${ownerName(note.agentId)}`,
    );
  });
};

/** How many live notes need a look, and how many are archived, for the status chips. */
export const statusCounts = (
  notes: ReadonlyArray<Note>,
  now: Date,
): { active: number; look: number; archived: number } => ({
  active: notes.filter((note) => note.archivedAt === null).length,
  look: notes.filter((note) => needsLook(note, now)).length,
  archived: notes.filter((note) => note.archivedAt !== null).length,
});

export type SortKey =
  'id' | 'title' | 'owner' | 'scope' | 'trigger' | 'tokens' | 'confirmed' | 'expires';

/** Oldest confirmation first: Confirmed is an age, and the number columns start high to low. */
export const defaultSort: SortState = { key: 'confirmed', direction: 'desc' };

/**
 * What an Always note costs every session it reaches is its header; a Relevance note costs its
 * whole text, only when picked. Null until the count worker has measured it.
 */
export const tokenCost = (note: Note): number | null =>
  note.trigger === 'ALWAYS' ? note.headerTokens : note.contentTokens;

const shareRank: Record<NoteShare, number> = { none: 0, role: 1, all: 2 };

/**
 * Orders the notes by one column. Numbers (tokens, confirmation age, time to expiry) go high to low
 * on 'desc', and a note with no figure (unmeasured, or never expires) stays last either way.
 * Equal rows keep the order given, so the hub's order breaks ties. O(n log n) time, O(n) memory.
 */
export const sortNotes = (
  notes: ReadonlyArray<Note>,
  sort: SortState,
  ownerName: (agentId: number) => string,
  now: Date,
): Array<Note> => {
  const { direction } = sort;
  switch (sort.key as SortKey) {
    case 'id':
      return sortRows(notes, (note) => note.id, 'number', direction);
    case 'title':
      return sortRows(notes, (note) => note.title, 'text', direction);
    case 'owner':
      return sortRows(notes, (note) => ownerName(note.agentId), 'text', direction);
    case 'scope':
      return sortRows(notes, (note) => shareRank[note.share], 'number', direction);
    case 'trigger':
      return sortRows(notes, (note) => note.trigger, 'text', direction);
    case 'tokens':
      return sortRows(notes, (note) => tokenCost(note) ?? Number.NaN, 'number', direction);
    case 'expires':
      return sortRows(
        notes,
        (note) => (note.expiresAt === null ? Number.NaN : Date.parse(note.expiresAt)),
        'number',
        // the column's first click is 'desc', which for a date reads as soonest first
        direction === 'asc' ? 'desc' : 'asc',
      );
    case 'confirmed':
    default:
      return sortRows(
        notes,
        (note) => now.getTime() - Date.parse(note.lastConfirmedAt),
        'number',
        direction,
      );
  }
};

// ---- the address: filters live in the query string so a link opens the same view ----

const idOf = (word: string | null): number | null => {
  const id = Number(word);
  return word !== null && Number.isSafeInteger(id) && id > 0 ? id : null;
};

const listOf = <Item extends string>(
  word: string | null,
  allowed: ReadonlyArray<Item>,
): Array<Item> =>
  (word ?? '')
    .split(',')
    .filter((item): item is Item => (allowed as ReadonlyArray<string>).includes(item));

/** The filters an address holds: ?agent=3&mode=receives&project=2|none&status=look&scope=role,all&trigger=ALWAYS */
export const filtersFromParams = (params: URLSearchParams): NoteFilters => {
  const project = params.get('project');
  const status = params.get('status');
  return {
    query: '',
    agentId: idOf(params.get('agent')),
    agentMode: params.get('mode') === 'receives' ? 'receives' : 'owns',
    project: project === 'none' ? 'global' : (idOf(project) ?? 'every'),
    status: status === 'look' || status === 'archived' ? status : 'active',
    scopes: listOf(params.get('scope'), noteShares),
    triggers: listOf(params.get('trigger'), noteTriggers),
  };
};

const projectParam = (project: ProjectFilter): string | null => {
  if (project === 'every') {
    return null;
  }
  return project === 'global' ? 'none' : String(project);
};

/** The query-string changes that make `filters` the address' filters; a default is removed. */
export const paramsOfFilters = (filters: NoteFilters): Record<string, string | null> => ({
  agent: filters.agentId === null ? null : String(filters.agentId),
  mode: filters.agentId !== null && filters.agentMode === 'receives' ? 'receives' : null,
  project: projectParam(filters.project),
  status: filters.status === 'active' ? null : filters.status,
  scope: filters.scopes.length === 0 ? null : filters.scopes.join(','),
  trigger: filters.triggers.length === 0 ? null : filters.triggers.join(','),
});
