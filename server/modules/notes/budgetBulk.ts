import { Op } from 'sequelize';
import AgentRole from '../../database/models/AgentRole';
import Note from '../../database/models/Note';
import NoteProject from '../../database/models/NoteProject';
import NoteRole from '../../database/models/NoteRole';
import ProjectNoteBudget from '../../database/models/ProjectNoteBudget';
import type { NoteBudgetUse } from '../../../shared/validation/Note';
import { hubSettings } from '../settings/hubSettings';
import type { AudienceScope } from './audience';
import { attempt } from './errors';
import type { NoteResult } from './errors';

/*
 * The always-on budget use of many scopes at once, in a number of queries that does not depend on
 * how many scopes there are: the budget rows, the hub-wide budget, the user's live always-on notes,
 * the roles and projects those notes name and the roles the scopes' agents hold (six queries). This
 * is the one computation of the budget: budget.ts noteBudgetUse (one scope) calls it too. Its
 * audience test is audience.ts's rule applied in memory, and the tests hold the two to the same
 * answers.
 */

interface LoadedNotes {
  notes: Array<Note>;
  rolesOfNote: Map<number, Set<number>>;
  projectsOfNote: Map<number, Set<number>>;
  rolesOfAgent: Map<number, Set<number>>;
}

const groupLinked = (
  links: ReadonlyArray<{ key: number; linkedId: number }>,
): Map<number, Set<number>> => {
  const grouped = new Map<number, Set<number>>();
  for (const { key, linkedId } of links) {
    const linked = grouped.get(key) ?? new Set<number>();
    linked.add(linkedId);
    grouped.set(key, linked);
  }
  return grouped;
};

// O(notes + role and project links) time and memory; four queries.
const loadAlwaysOn = async (
  userId: number,
  agentIds: ReadonlyArray<number>,
  now: Date,
): Promise<LoadedNotes> => {
  const notes = await Note.findAll({
    where: {
      userId,
      trigger: 'ALWAYS',
      archivedAt: null,
      [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: now } }],
    },
    order: [['id', 'ASC']],
  });
  const roleNoteIds = notes.filter((note) => note.share === 'role').map((note) => note.id);
  const [noteLinks, agentLinks, projectLinks] = await Promise.all([
    roleNoteIds.length === 0
      ? Promise.resolve([])
      : NoteRole.findAll({ where: { userId, noteId: roleNoteIds } }),
    agentIds.length === 0
      ? Promise.resolve([])
      : AgentRole.findAll({ where: { userId, agentId: [...agentIds] } }),
    notes.length === 0
      ? Promise.resolve([])
      : NoteProject.findAll({ where: { userId, noteId: notes.map((note) => note.id) } }),
  ]);
  return {
    notes,
    projectsOfNote: groupLinked(
      projectLinks.map((link) => ({ key: link.noteId, linkedId: link.projectId })),
    ),
    rolesOfNote: groupLinked(
      noteLinks.map((link) => ({ key: link.noteId, linkedId: link.roleId })),
    ),
    rolesOfAgent: groupLinked(
      agentLinks.map((link) => ({ key: link.agentId, linkedId: link.roleId })),
    ),
  };
};

// audience.ts's rule, for one note and one scope.
const inAudience = (note: Note, scope: AudienceScope, loaded: LoadedNotes): boolean => {
  const projects = loaded.projectsOfNote.get(note.id);
  if (projects !== undefined && (scope.projectId === null || !projects.has(scope.projectId))) {
    return false;
  }
  if (note.agentId === scope.agentId || note.share === 'all') return true;
  if (note.share !== 'role') return false;
  const noteRoles = loaded.rolesOfNote.get(note.id);
  const heldRoles = loaded.rolesOfAgent.get(scope.agentId);
  if (noteRoles === undefined || heldRoles === undefined) return false;
  return [...noteRoles].some((roleId) => heldRoles.has(roleId));
};

/*
 * `noteBudgetUse` for each scope, in the scopes' order. Six queries whatever the number of scopes;
 * O(scopes x always-on notes) time in memory, O(notes) memory.
 */
export const noteBudgetUses = async (
  userId: number,
  scopes: ReadonlyArray<AudienceScope>,
  now: Date = new Date(),
): Promise<NoteResult<Array<NoteBudgetUse>>> =>
  attempt(async () => {
    const [budgetRows, settings, loaded] = await Promise.all([
      ProjectNoteBudget.findAll({ where: { userId } }),
      hubSettings(),
      loadAlwaysOn(userId, [...new Set(scopes.map((scope) => scope.agentId))], now),
    ]);
    const tokensOfProject = new Map(budgetRows.map((row) => [row.projectId, row.tokens]));
    return scopes.map((scope): NoteBudgetUse => {
      const own = scope.projectId === null ? undefined : tokensOfProject.get(scope.projectId);
      const audience = loaded.notes.filter((note) => inAudience(note, scope, loaded));
      return {
        budgetTokens: own ?? settings.noteBudgetTokens,
        budgetSource: own === undefined ? 'hub' : 'project',
        usedTokens: audience.reduce((sum, note) => sum + (note.headerTokens ?? 0), 0),
        unmeasuredNotes: audience.filter((note) => note.headerTokens === null).length,
        alwaysOnNotes: audience.length,
      };
    });
  });
