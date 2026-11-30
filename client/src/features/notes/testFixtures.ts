import type { Agent } from '../library/api/types';
import type { Note } from './api/types';

/** The moment every notes test treats as now. */
export const NOW = new Date('2026-11-12T12:00:00.000Z');

const daysAgo = (days: number): string => new Date(NOW.getTime() - days * 86_400_000).toISOString();

export const aNote = (
  overrides: Partial<Note> & { readonly confirmedDaysAgo?: number } = {},
): Note => {
  const { confirmedDaysAgo = 1, ...rest } = overrides;
  return {
    id: 1,
    userId: 1,
    agentId: 1,
    projectId: null,
    title: 'The router lazy-loads every page except Hub',
    readWhen: 'Read when a page flashes blank on first visit',
    body: 'Pages load on demand.',
    share: 'none',
    trigger: 'ALWAYS',
    expiresAt: null,
    lastConfirmedAt: daysAgo(confirmedDaysAgo),
    archivedAt: null,
    lastEditedByKind: null,
    lastEditedByAgentId: null,
    archivedByKind: null,
    archivedByAgentId: null,
    archiveReason: null,
    version: 1,
    headerTokens: 34,
    contentTokens: 120,
    createdAt: daysAgo(200),
    updatedAt: daysAgo(confirmedDaysAgo),
    roleIds: [],
    ...rest,
  };
};

export const anAgent = (
  overrides: Partial<Agent> & { readonly id: number; readonly name: string },
): Agent => ({ roleIds: [], projectIds: [], ...overrides }) as Agent;
