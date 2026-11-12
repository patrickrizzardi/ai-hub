import { expect, test } from 'bun:test';

import type { Agent } from '../../library/api/types';
import type { NoteCleanupChange, NoteCleanupNote } from '../../notes/api/types';
import type { Car } from '../../notes/logic/budget';
import { makeNote } from '../../notes/testServer';
import { carsAfter, otherAgentsReached, tokensSaved } from './cleanup';

const note = (id: number, overrides: Partial<NoteCleanupNote> = {}): NoteCleanupNote => ({
  id,
  agentId: 1,
  projectId: null,
  title: `Note ${id}`,
  readWhen: 'when',
  trigger: 'ALWAYS',
  share: 'none',
  roleIds: [],
  version: 1,
  archivedAt: null,
  headerTokens: 30,
  exists: true,
  ...overrides,
});
const held = [note(1), note(2), note(3, { trigger: 'RELEVANCE' }), note(4, { exists: false })];
const noteById = (id: number): NoteCleanupNote | undefined => held.find((one) => one.id === id);

const merge = (noteIds: Array<number>, headerTokens: number | null): NoteCleanupChange => ({
  kind: 'merge',
  noteIds,
  title: 'Merged',
  readWhen: 'when',
  body: '',
  trigger: 'ALWAYS',
  share: 'none',
  roleIds: [],
  projectId: null,
  reason: 'r',
  headerTokens,
  contentTokens: null,
});

// Bug: the Inbox promises "−N tok" per change; counting a relevance note, a deleted note or a
// narrowing that keeps the trigger as saved always-on tokens, or forgetting the merged note's own
// header, shows the owner a saving the agent will not get. Tier: High (a figure the owner approves on).
test.each([
  [
    'an archive frees the header of a live always-on note',
    { kind: 'archive', noteId: 1, reason: 'r' },
    30,
  ],
  ['an archive of a relevance note frees nothing', { kind: 'archive', noteId: 3, reason: 'r' }, 0],
  ['an archive of a deleted note frees nothing', { kind: 'archive', noteId: 4, reason: 'r' }, 0],
  ['a merge frees its sources and adds the new note', merge([1, 2], 20), 40],
  ['a merge into an unmeasured note adds nothing', merge([1, 2], null), 60],
  [
    'a narrowing to relevance frees the header',
    { kind: 'narrow', noteId: 1, trigger: 'RELEVANCE', reason: 'r' },
    30,
  ],
  [
    'a narrowing of the audience alone frees nothing',
    { kind: 'narrow', noteId: 1, share: 'none', reason: 'r' },
    0,
  ],
] as const)('%s', (_name, change, expected) => {
  expect(tokensSaved(change, noteById)).toBe(expected);
});

const agent = (id: number, roleIds: Array<number>): Agent =>
  ({ id, name: `Agent ${id}`, roleIds }) as Agent;

// Bug: a change to a note shared with a role does not tell the owner who else loads it, or names
// the proposing agent or an agent outside the role. Tier: High (an approval changes their notes too).
test('a shared note names the other agents that load it, and a private one names no one', () => {
  const agents = [agent(1, [10]), agent(2, [10]), agent(3, [20])];
  const shared = [note(1, { share: 'role', roleIds: [10] }), note(2)];
  const archive = (noteId: number): NoteCleanupChange => ({ kind: 'archive', noteId, reason: 'r' });
  expect(otherAgentsReached(archive(1), shared, agents, 1).map((one) => one.id)).toEqual([2]);
  expect(otherAgentsReached(archive(2), shared, agents, 1)).toEqual([]);
});

const carOf = (id: number, agentId: number): Car => ({
  note: makeNote(id, { agentId }),
  kind: 'own',
  tokens: 30,
  past: false,
});

// Bug (shipped, fcb0eab): the After strip kept a note whose share narrowing took it out of the
// proposing agent's reach (another agent's note made private, or shared with a role the agent does
// not hold) while the figure beside it had dropped its tokens, so strip and number disagreed; a
// narrowing to a project must still keep the note. Tier: High (the strip the owner approves on).
test.each<[string, number, Partial<Extract<NoteCleanupChange, { kind: 'narrow' }>>, boolean]>([
  ['made private, held by another agent', 2, { share: 'none' }, false],
  ['shared with a role the agent does not hold', 2, { share: 'role', roleIds: [20] }, false],
  ['shared with a role the agent holds', 2, { share: 'role', roleIds: [10] }, true],
  ['narrowed to a project, held by another agent', 2, { projectId: 5 }, true],
  ['made private, held by the agent itself', 1, { share: 'none' }, true],
])('carsAfter, a note %s', (_name, ownerId, narrowing, kept) => {
  const change: NoteCleanupChange = { kind: 'narrow', noteId: 7, reason: 'r', ...narrowing };
  const proposal = { changes: [change], agentId: 1, createdAt: '2026-11-01T00:00:00Z' };
  const after = carsAfter([carOf(7, ownerId)], proposal as never, 100, agent(1, [10]));
  expect(after.map((car) => car.note.id)).toEqual(kept ? [7] : []);
});
