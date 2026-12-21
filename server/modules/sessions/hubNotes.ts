import AgentRole from '../../database/models/AgentRole';
import NoteRole from '../../database/models/NoteRole';
import Project from '../../database/models/Project';
import Role from '../../database/models/Role';
import {
  NoteEditListSchema,
  NoteInputSchema,
  NoteUpdateSchema,
} from '../../../shared/validation/Note';
import { applyTextEdits, textEditRefusalText } from '../../../shared/utils/textEdits';
import type {
  NoteAttributes,
  NoteEditor,
  NoteShare,
  NoteTrigger,
  NoteView,
} from '../../../shared/validation/Note';
import { measureTokens } from '../claude/tokenMeter';
import { HubToolError } from '../claude/tools/contract';
import { agentProjectIds } from '../projects/agentAccess';
import type { HubCaller } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import {
  bodyTokensRefusal,
  budgetRefusal,
  checkNeededBy,
  duplicateRefusal,
  expiryOfAnswers,
  findDuplicateTitle,
  futureExpiry,
  NOTE_BODY_TOKENS_MAX,
  projectsOfAnswer,
  shareOfAnswers,
  triggerOfAnswer,
} from '../claude/tools/noteAnswers';
import type { AppliesTo, HeldRole } from '../claude/tools/noteAnswers';
import type {
  NoteBudgetAfter,
  NoteCost,
  NoteDetail,
  NoteOps,
  NoteShown,
  NoteWritten,
} from '../claude/tools/noteOps';
import { findAudienceNotes } from '../notes/audience';
import type { AudienceScope } from '../notes/audience';
import { noteBudgetUses } from '../notes/budgetBulk';
import { withBudgetLock } from '../notes/budgetLock';
import { storeNoteCounts } from '../notes/counts';
import { isCleanupSession } from '../notes/cleanups';
import { NoteError, parseInput } from '../notes/errors';
import type { NoteResult } from '../notes/errors';
import {
  archiveNote,
  confirmNote,
  createNote,
  findEveryNote,
  findNote,
  updateNote,
  viewsOfAttributes,
} from '../notes/notes';
import { renderPromptNoteFull, renderPromptNoteHeader } from '../notes/promptText';
import { stillGranted } from './hubGrant';
import { ownedSession } from './sessions';

/*
 * The hub operations behind the note tools (claude/tools/notes.ts), bound to the calling session.
 * The user, the agent and the project are the session's own record: the user and agent are the
 * caller's, fixed when the session's ops were built, and the project is read from the session's row
 * on every call (change_project moves it), so none of them is ever the model's to say. Every call
 * checks the tool's grant again (hubGrant.ts), so a tool the owner took away stops at the next call.
 *
 * Every read is bounded by the agent's audience (notes/audience.ts findAudienceNotes) for the
 * session's project: a note outside it answers "No such note", the same as one that does not exist,
 * so the tools reveal nothing the agent could not see. A write also needs the note to be the
 * caller's own (its owner agent): a note shared with the caller is readable and never changeable.
 * The one exception to the audience is read_archived_notes, which has no audience to ask (an
 * archived note is in no audience) and reads the caller's own archived notes, in its project or
 * global.
 *
 * Every refusal is a HubToolError, thrown here (the notes module answers errors as values, which
 * orRefuse turns into the throw the tools' failure() turns into text); a database failure is thrown
 * as what it is, so the tool logs it and answers a fixed text.
 *
 * Writes are checked cheapest first, and nothing is saved by a refused call: the answers, the
 * caller's ownership and the version, the text's shape (the notes module's schema), the near-
 * duplicate title, then the token count (a measurement through the token meter, which can take
 * seconds and can fail: that failure is its own named refusal, never a guessed count), the body's
 * token limit, and the always-on budget. The note is written with the counts measured, stored on
 * the row at once, so the budget already counts it for the agent's next call.
 *
 * The budget check and the write that follows it run under one lock per user (notes/budgetLock.ts),
 * counts stored included, so two always-on writes by agents sharing a budget cannot both read the
 * use before either landed. The slow token measurement runs before the lock and is never held
 * under it. It also stops waiting at the hub tool's limit (settings.ts waitMs), so a call the CLI
 * would time out has refused, and saved nothing, before the CLI gives up.
 */

// Throws the refusal an agent reads for a refused result; a 'failed' one throws its cause.
export const orRefuse = <T>(result: NoteResult<T>): T => {
  if (result.ok) return result.value;
  const { error } = result;
  if (error.kind === 'notFound') throw noSuchNote();
  if (error.kind === 'failed') throw error.cause ?? error;
  if (error.kind === 'invalid' && error.issues.length > 0) {
    throw new HubToolError(
      `${error.issues.map(({ path, message }) => (path === '' ? message : `${path}: ${message}`)).join('; ')}. Nothing was saved.`,
    );
  }
  throw new HubToolError(error.message);
};

/*
 * The projects a note may name: each must be one the agent may use (agentProjectIds), so a note
 * cannot be scoped to, or hide itself in, a project the agent has no access to. The refusal names
 * the ids it may use.
 */
const reachableProjectsOf = async (
  caller: Caller,
  appliesTo: AppliesTo,
  projectIds: Array<number>,
): Promise<Array<number>> => {
  if (appliesTo !== 'these-projects') return projectIds;
  const usable = await agentProjectIds(caller.userId, caller.agentId);
  const refused = projectIds.filter((projectId) => !usable.includes(projectId));
  if (refused.length > 0) {
    throw new HubToolError(
      `You cannot use ${refused.length === 1 ? 'project' : 'projects'} ${refused.join(', ')}. The projects you can use: ${usable.length === 0 ? 'none' : usable.join(', ')}. Nothing was saved.`,
    );
  }
  return projectIds;
};

// The same text for a note that does not exist and one outside the caller's reach, so it reveals neither.
const noSuchNote = (): HubToolError =>
  new HubToolError(
    'No such note. Check the id: list_notes shows the notes you can see (read_archived_notes, if you have it, the archived ones).',
  );

export type Caller = HubCaller & { agentId: number };

// The scope the session's audience is asked for: the session's own project, null for none.
export const scopeOf = async (caller: Caller): Promise<AudienceScope> => {
  const session = await ownedSession(caller.userId, caller.sessionId);
  return {
    userId: caller.userId,
    agentId: caller.agentId,
    projectId: session.noProject ? null : session.projectId,
  };
};

// The roles the agent holds, by name.
export const rolesHeldBy = async ({ userId, agentId }: Caller): Promise<Array<HeldRole>> => {
  const links = await AgentRole.findAll({ where: { agentId, userId } });
  if (links.length === 0) return [];
  const roles = await Role.findAll({
    where: { id: links.map((link) => link.roleId), userId },
    order: [['name', 'ASC']],
  });
  return roles.map(({ id, name }) => ({ id, name }));
};

// The names of the roles each note is shared with, by note id. O(notes) queries: two.
const roleNamesOf = async (
  userId: number,
  noteIds: ReadonlyArray<number>,
): Promise<Map<number, Array<string>>> => {
  const names = new Map<number, Array<string>>();
  if (noteIds.length === 0) return names;
  const links = await NoteRole.findAll({ where: { noteId: [...noteIds], userId } });
  if (links.length === 0) return names;
  const roles = await Role.findAll({
    where: { id: [...new Set(links.map((link) => link.roleId))], userId },
  });
  for (const link of links) {
    const name = roles.find((role) => role.id === link.roleId)?.name;
    if (name !== undefined) {
      names.set(link.noteId, [...(names.get(link.noteId) ?? []), name].sort());
    }
  }
  return names;
};

// Who, in the words the note tools show the caller: 'you' for the caller itself.
const actorLabel = (
  kind: 'owner' | 'agent' | 'hub' | null,
  agentId: number | null,
  callerAgentId: number,
): string => {
  if (kind === null) return 'unknown';
  if (kind !== 'agent') return kind === 'owner' ? 'the owner' : 'the hub';
  if (agentId === null) return 'a deleted agent';
  return agentId === callerAgentId ? 'you' : `agent ${agentId}`;
};

const shownOf = (note: NoteView, roleNames: Array<string>, callerAgentId: number): NoteShown => ({
  id: note.id,
  title: note.title,
  readWhen: note.readWhen,
  projectIds: note.projectIds,
  share: note.share,
  roleNames,
  trigger: note.trigger,
  expiresAt: note.expiresAt,
  lastConfirmedAt: note.lastConfirmedAt,
  version: note.version,
  ownNote: note.agentId === callerAgentId,
  lastEditedBy: actorLabel(note.lastEditedByKind, note.lastEditedByAgentId, callerAgentId),
  archived:
    note.archivedAt === null
      ? null
      : {
          at: note.archivedAt,
          by: actorLabel(note.archivedByKind, note.archivedByAgentId, callerAgentId),
          reason: note.archiveReason,
        },
  headerTokens: note.headerTokens,
  contentTokens: note.contentTokens,
});

const showAll = async (
  caller: Caller,
  notes: ReadonlyArray<NoteAttributes>,
): Promise<Array<NoteShown>> => {
  const [names, views] = await Promise.all([
    roleNamesOf(
      caller.userId,
      notes.map((note) => note.id),
    ),
    viewsOfAttributes(notes),
  ]);
  return views.map((view) => shownOf(view, names.get(view.id) ?? [], caller.agentId));
};

const showView = (view: NoteView, roleNames: Array<string>, callerAgentId: number): NoteShown =>
  shownOf(view, roleNames, callerAgentId);

// The note whole, for a view whose role names are asked for.
const detailOf = async (caller: Caller, view: NoteView): Promise<NoteDetail> => {
  const names = await roleNamesOf(caller.userId, [view.id]);
  return { ...showView(view, names.get(view.id) ?? [], caller.agentId), body: view.body };
};

// A note of the caller's audience, or "No such note".
const inAudience = async (scope: AudienceScope, id: number): Promise<NoteAttributes> => {
  const note = orRefuse(await findAudienceNotes(scope)).find((candidate) => candidate.id === id);
  if (note === undefined) throw noSuchNote();
  return note;
};

// The caller's own note of its audience: a note shared with it is readable, never changeable.
const ownInAudience = async (
  caller: Caller,
  scope: AudienceScope,
  id: number,
): Promise<NoteAttributes> => {
  const note = await inAudience(scope, id);
  if (note.agentId !== caller.agentId) {
    throw new HubToolError(
      `Note ${id} was written by another agent. You can read it, but only its owner can change or archive it. Write your own note (create_note) if yours differs.`,
    );
  }
  return note;
};

// The promise's value, or a rejection once `ms` have passed; the promise itself is left to finish.
const withinTime = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
  // AbortSignal.timeout holds no timer open and needs no clearing
  const expired = new Promise<never>((_resolve, reject) => {
    AbortSignal.timeout(ms).addEventListener('abort', () => {
      reject(new Error(`The token meter did not answer within ${ms} ms`));
    });
  });
  return Promise.race([promise, expired]);
};

/*
 * Measures the note's header and its full text (both as sent in the prompt) and its body alone, in
 * one call to the token meter. The meter boots throwaway sessions (seconds) and can fail, for one
 * thing when the owner has no usable Claude account; that failure is a named refusal and nothing is
 * guessed.
 */
export const measured = async (
  userId: number,
  note: { title: string; readWhen: string; body: string },
  waitMs: number,
): Promise<NoteCost & { bodyTokens: number }> => {
  try {
    const [headerTokens, contentTokens, bodyTokens] = await withinTime(
      measureTokens([renderPromptNoteHeader(note), renderPromptNoteFull(note), note.body], userId),
      waitMs,
    );
    if (headerTokens === undefined || contentTokens === undefined || bodyTokens === undefined) {
      throw new Error('The token meter answered fewer counts than texts');
    }
    return { headerTokens, contentTokens, bodyTokens };
  } catch (error) {
    console.error('Counting a note’s tokens failed', error);
    throw new HubToolError(
      'Token count unavailable: the hub could not measure this note’s size, so nothing was saved. Try again later.',
    );
  }
};

/*
 * Refuses a note write in a notes cleanup session (notes/cleanups.ts): the cleanup's one way to
 * change notes is the proposal the owner approves, so a session sent to propose changes cannot make
 * them first. Reads are not refused.
 */
const refuseInCleanupSession = async (caller: Caller): Promise<void> => {
  if (orRefuse(await isCleanupSession(caller.userId, caller.sessionId))) {
    throw new HubToolError(
      'This is a notes cleanup session: nothing changes until the owner approves your proposal, so create_note, update_note and delete_note are refused here. Propose the change with propose_notes_cleanup.',
    );
  }
};

// Refuses a body over the limit.
export const assertBodyWithinLimit = (bodyTokens: number): void => {
  if (bodyTokens > NOTE_BODY_TOKENS_MAX) throw new HubToolError(bodyTokensRefusal(bodyTokens));
};

/*
 * The scopes an always-on write is judged in: for a global note (which loads in every project the
 * agent works in) the session's own and each other project the agent is attached to, for a note of
 * several projects each of them, so the note cannot push the agent over a lower override of a
 * project the write was not made in. The session's scope is first when the note loads in it.
 */
const budgetScopesOf = async (
  caller: Caller,
  scope: AudienceScope,
  noteProjectIds: ReadonlyArray<number>,
): Promise<Array<AudienceScope>> => {
  if (noteProjectIds.length > 0) {
    const sessionFirst = (projectId: number): number => (projectId === scope.projectId ? 0 : 1);
    return [...noteProjectIds]
      .sort((first, second) => sessionFirst(first) - sessionFirst(second))
      .map((projectId) => ({ ...scope, projectId }));
  }
  const others = (await agentProjectIds(caller.userId, caller.agentId)).filter(
    (projectId) => projectId !== scope.projectId,
  );
  return [scope, ...others.map((projectId) => ({ ...scope, projectId }))];
};

// The note an always-on write replaces: what it counts for now, in the scopes it loads in.
interface ReplacedNote {
  projectIds: ReadonlyArray<number>;
  headerTokens: number;
}

/*
 * For an always-on note: refuses when, in any scope the note loads in (budgetScopesOf), the use
 * less what the note already counts for there (`replaced`, its stored header tokens when it is an
 * always-on note that loads in that scope) plus its new header is over that scope's budget; a
 * budget of 0 is off, and a note whose header does not grow is never refused, so an owner lowering
 * the budget does not lock the agent out of fixing a note. The refusal for a project other than the
 * session's names it. Answers the use after the write in the session's scope. Two queries for the
 * scopes, then five for all of them together (budgetBulk.ts), however many projects.
 */
const checkBudget = async (
  caller: Caller,
  scope: AudienceScope,
  write: { projectIds: ReadonlyArray<number>; headerTokens: number; replaced: ReplacedNote | null },
): Promise<NoteBudgetAfter> => {
  const scopes = await budgetScopesOf(caller, scope, write.projectIds);
  const uses = orRefuse(await noteBudgetUses(caller.userId, scopes));
  const usedAfter = (
    judged: AudienceScope,
    usedTokens: number,
  ): { replacing: number; after: number } => {
    const replacing =
      write.replaced !== null &&
      (write.replaced.projectIds.length === 0 ||
        (judged.projectId !== null && write.replaced.projectIds.includes(judged.projectId)))
        ? write.replaced.headerTokens
        : 0;
    return { replacing, after: usedTokens - replacing + write.headerTokens };
  };
  for (const [position, use] of uses.entries()) {
    const judged = scopes[position];
    if (judged === undefined) continue;
    const { replacing, after } = usedAfter(judged, use.usedTokens);
    if (use.budgetTokens > 0 && after > use.budgetTokens && write.headerTokens > replacing) {
      const projectName =
        position === 0 || judged.projectId === null
          ? undefined
          : (await Project.findOne({ where: { id: judged.projectId, userId: caller.userId } }))
              ?.name;
      throw new HubToolError(
        budgetRefusal({
          budgetTokens: use.budgetTokens,
          usedTokens: use.usedTokens - replacing,
          headerTokens: write.headerTokens,
          ...(projectName === undefined ? {} : { projectName }),
        }),
      );
    }
  }
  // the first scope is the session's when the note loads in it; it is always judged
  const [firstUse] = uses;
  const [firstScope] = scopes;
  if (firstUse === undefined || firstScope === undefined) {
    throw new Error('The budget check judged no scope');
  }
  return {
    usedTokens: usedAfter(firstScope, firstUse.usedTokens).after,
    budgetTokens: firstUse.budgetTokens,
  };
};

// Stores the measured counts on the written note. The write already stands, so a failure to store
// is logged and the counts stay for the count worker, which measures any note left null.
const storeCounts = async (view: NoteView, cost: NoteCost): Promise<void> => {
  const stored = await storeNoteCounts(view, cost);
  if (!stored.ok) console.error(`Storing the counts of note ${view.id} failed`, stored.error);
};

// A note write by an agent's tool is the agent's own.
const agentEditor = (caller: Caller): NoteEditor => ({ kind: 'agent', agentId: caller.agentId });

const noteCreate =
  (caller: Caller, limits: HubToolLimits): NoteOps['noteCreate'] =>
  async (input) => {
    await stillGranted(caller, 'mcp__hub__create_note');
    await refuseInCleanupSession(caller);
    orRefuse(checkNeededBy(input.neededBy));
    const scope = await scopeOf(caller);
    const expiresAt = orRefuse(expiryOfAnswers(input.howLongTrue, input.expiresAt, new Date()));
    const projectIds = await reachableProjectsOf(
      caller,
      input.appliesTo,
      orRefuse(projectsOfAnswer(input.appliesTo, scope.projectId, input.projectIds)),
    );
    const roles = input.whoElseActs === 'agents-sharing-my-role' ? await rolesHeldBy(caller) : [];
    const { share, roleIds } = orRefuse(shareOfAnswers(input.whoElseActs, input.role, roles));
    const trigger = triggerOfAnswer(input.mustNeverBeMissed);

    // the notes module's schema normalizes the text and enforces the title and readWhen limits
    const raw = {
      agentId: caller.agentId,
      title: input.title,
      readWhen: input.readWhen,
      body: input.body,
      trigger,
      share,
      roleIds,
      projectIds,
      expiresAt,
    };
    const note = orRefuse(parseInput(NoteInputSchema, raw));
    const audience = orRefuse(await findAudienceNotes(scope));
    const duplicate = findDuplicateTitle(note.title, audience);
    if (duplicate !== undefined) throw new HubToolError(duplicateRefusal(note.title, duplicate));

    const { bodyTokens, ...cost } = await measured(caller.userId, note, limits.waitMs);
    assertBodyWithinLimit(bodyTokens);
    const write = async (): Promise<{ view: NoteView; budget: NoteBudgetAfter | null }> => {
      const budget =
        trigger === 'ALWAYS'
          ? await checkBudget(caller, scope, {
              projectIds,
              headerTokens: cost.headerTokens,
              replaced: null,
            })
          : null;
      const created = orRefuse(await createNote(caller.userId, raw, agentEditor(caller)));
      await storeCounts(created, cost);
      return { view: created, budget };
    };
    // the check and the write stand or fall together: only an always-on note is gated by a budget
    const { view, budget } = await (trigger === 'ALWAYS'
      ? withBudgetLock(caller.userId, write)
      : write());
    const names = await roleNamesOf(caller.userId, [view.id]);
    return { note: showView(view, names.get(view.id) ?? [], caller.agentId), cost, budget };
  };

// The share an update that names no `whoElseActs` keeps; a role named then has nothing to apply to.
const keepShare = (
  current: NoteView,
  role: string | undefined,
): NoteResult<{ share: NoteView['share']; roleIds: Array<number> }> =>
  role === undefined
    ? { ok: true, value: { share: current.share, roleIds: current.roleIds } }
    : {
        ok: false,
        error: new NoteError(
          'role goes with whoElseActs "agents-sharing-my-role"; give both, or leave role out.',
          'invalid',
        ),
      };

/*
 * The token cost of the note an update makes: measured again when its text changed or the stored
 * counts are missing, else the stored counts stand. The body limit is checked on a measured body.
 */
const costOfUpdate = async (
  meter: { userId: number; waitMs: number },
  current: NoteView,
  note: { title: string; readWhen: string; body: string },
  textChanged: boolean,
): Promise<NoteCost> => {
  if (!textChanged && current.headerTokens !== null && current.contentTokens !== null) {
    return { headerTokens: current.headerTokens, contentTokens: current.contentTokens };
  }
  const { bodyTokens, ...cost } = await measured(meter.userId, note, meter.waitMs);
  assertBodyWithinLimit(bodyTokens);
  return cost;
};

// The expiry an update asks for, as the fields to write: none left out keeps it, null clears it.
const expiryOfUpdate = (expiresAt: string | null | undefined): { expiresAt?: string | null } => {
  if (expiresAt === undefined) return {};
  return { expiresAt: expiresAt === null ? null : orRefuse(futureExpiry(expiresAt, new Date())) };
};

// A note after an update, as the notes module's update takes it (shared/validation/Note.ts).
interface UpdatedNote {
  version: number;
  title: string;
  readWhen: string;
  body: string;
  trigger: NoteTrigger;
  share: NoteShare;
  roleIds: Array<number>;
  projectIds: Array<number>;
  expiresAt?: string | null;
}

const NOTHING_TO_CHANGE =
  'Nothing to change: give at least one of title, readWhen, body, edits, expiresAt, appliesTo, whoElseActs or mustNeverBeMissed.';

/*
 * The body an update makes: `body` replaces it, `edits` change the current one (the body at the
 * version the caller sent, which the caller's version check has just matched and the write checks
 * again under the note's lock), and neither keeps it. Refuses both together, and the first edit
 * that matches nowhere, or more than once without replaceAll, naming its position and the count.
 */
const bodyOfUpdate = (current: NoteView, input: Parameters<NoteOps['noteUpdate']>[0]): string => {
  if (input.edits === undefined) return input.body ?? current.body;
  if (input.body !== undefined) {
    throw new HubToolError(
      'Give body or edits, not both: body replaces the whole text, edits change part of it. Nothing was saved.',
    );
  }
  const edits = orRefuse(parseInput(NoteEditListSchema, input.edits));
  const edited = applyTextEdits(current.body, edits);
  if (edited.ok) return edited.value;
  const { index } = edited.refusal;
  throw new HubToolError(
    `edits.${index}.oldText: ${textEditRefusalText(edited.refusal, ' in the body')}. Nothing was saved.`,
  );
};

/*
 * The note an update makes, in the notes module's input form: the current note with the fields the
 * call gave replaced, the answers mapped as create_note maps them. Refuses a call that gives no
 * field to change.
 */
const updatedFields = async (
  caller: Caller,
  scope: AudienceScope,
  current: NoteView,
  input: Parameters<NoteOps['noteUpdate']>[0],
): Promise<UpdatedNote> => {
  const given = [
    input.title,
    input.readWhen,
    input.body,
    input.edits,
    input.expiresAt,
    input.appliesTo,
    input.whoElseActs,
    input.mustNeverBeMissed,
  ];
  if (given.every((field) => field === undefined)) throw new HubToolError(NOTHING_TO_CHANGE);
  if (input.appliesTo === undefined && input.projectIds !== undefined) {
    throw new HubToolError(
      'projectIds goes with appliesTo "these-projects"; give both, or leave projectIds out.',
    );
  }
  const projectIds =
    input.appliesTo === undefined
      ? current.projectIds
      : await reachableProjectsOf(
          caller,
          input.appliesTo,
          orRefuse(projectsOfAnswer(input.appliesTo, scope.projectId, input.projectIds)),
        );
  const sharing =
    input.whoElseActs === undefined
      ? orRefuse(keepShare(current, input.role))
      : orRefuse(
          shareOfAnswers(
            input.whoElseActs,
            input.role,
            input.whoElseActs === 'agents-sharing-my-role' ? await rolesHeldBy(caller) : [],
          ),
        );
  return {
    version: input.version,
    title: input.title ?? current.title,
    readWhen: input.readWhen ?? current.readWhen,
    body: bodyOfUpdate(current, input),
    trigger:
      input.mustNeverBeMissed === undefined
        ? current.trigger
        : triggerOfAnswer(input.mustNeverBeMissed),
    share: sharing.share,
    roleIds: sharing.roleIds,
    projectIds,
    ...expiryOfUpdate(input.expiresAt),
  };
};

const noteUpdate =
  (caller: Caller, limits: HubToolLimits): NoteOps['noteUpdate'] =>
  async (input) => {
    await stillGranted(caller, 'mcp__hub__update_note');
    await refuseInCleanupSession(caller);
    const scope = await scopeOf(caller);
    await ownInAudience(caller, scope, input.id);
    const current = orRefuse(await findNote(caller.userId, input.id));
    if (current.version !== input.version) {
      throw new HubToolError(
        `This note changed since you read it: your edit is of version ${input.version}, and it is now version ${current.version}. Read it again (read_note) and make your edit again.`,
      );
    }
    const raw = await updatedFields(caller, scope, current, input);
    const note = orRefuse(parseInput(NoteUpdateSchema, raw));
    if (input.title !== undefined) {
      const duplicate = findDuplicateTitle(
        note.title,
        orRefuse(await findAudienceNotes(scope)),
        current.id,
      );
      if (duplicate !== undefined) throw new HubToolError(duplicateRefusal(note.title, duplicate));
    }

    const textChanged =
      note.title !== current.title ||
      note.readWhen !== current.readWhen ||
      note.body !== current.body;
    const cost = await costOfUpdate(
      { userId: caller.userId, waitMs: limits.waitMs },
      current,
      note,
      textChanged,
    );
    const replaced =
      current.trigger === 'ALWAYS'
        ? { projectIds: current.projectIds, headerTokens: current.headerTokens ?? 0 }
        : null;
    const write = async (): Promise<{ view: NoteView; budget: NoteBudgetAfter | null }> => {
      const budget =
        raw.trigger === 'ALWAYS'
          ? await checkBudget(caller, scope, {
              projectIds: raw.projectIds,
              headerTokens: cost.headerTokens,
              replaced,
            })
          : null;
      const updated = orRefuse(
        await updateNote(caller.userId, current.id, raw, agentEditor(caller)),
      );
      await storeCounts(updated, cost);
      return { view: updated, budget };
    };
    const { view, budget } = await (raw.trigger === 'ALWAYS'
      ? withBudgetLock(caller.userId, write)
      : write());
    const names = await roleNamesOf(caller.userId, [view.id]);
    return { note: showView(view, names.get(view.id) ?? [], caller.agentId), cost, budget };
  };

const noteArchive =
  (caller: Caller): NoteOps['noteArchive'] =>
  async (id, reason) => {
    await stillGranted(caller, 'mcp__hub__delete_note');
    await refuseInCleanupSession(caller);
    const scope = await scopeOf(caller);
    await ownInAudience(caller, scope, id);
    const view = orRefuse(
      await archiveNote(caller.userId, id, { editor: agentEditor(caller), reason }),
    );
    const names = await roleNamesOf(caller.userId, [view.id]);
    return {
      note: showView(view, names.get(view.id) ?? [], caller.agentId),
      cost: { headerTokens: view.headerTokens, contentTokens: view.contentTokens },
      budget: null,
    } satisfies NoteWritten;
  };

const noteRead =
  (caller: Caller): NoteOps['noteRead'] =>
  async (id) => {
    await stillGranted(caller, 'mcp__hub__read_note');
    await inAudience(await scopeOf(caller), id);
    return detailOf(caller, orRefuse(await confirmNote(caller.userId, id)));
  };

const noteList =
  (caller: Caller): NoteOps['noteList'] =>
  async () => {
    await stillGranted(caller, 'mcp__hub__list_notes');
    return showAll(caller, orRefuse(await findAudienceNotes(await scopeOf(caller))));
  };

const archivedNotesRead =
  (caller: Caller): NoteOps['archivedNotesRead'] =>
  async (id) => {
    await stillGranted(caller, 'mcp__hub__read_archived_notes');
    const scope = await scopeOf(caller);
    const own = orRefuse(
      await findEveryNote(caller.userId, { agentId: String(caller.agentId), state: 'archived' }),
    ).filter(
      (note) =>
        note.projectIds.length === 0 ||
        (scope.projectId !== null && note.projectIds.includes(scope.projectId)),
    );
    if (id === undefined) {
      const names = await roleNamesOf(
        caller.userId,
        own.map((note) => note.id),
      );
      return {
        kind: 'list',
        notes: own.map((note) => showView(note, names.get(note.id) ?? [], caller.agentId)),
      };
    }
    const found = own.find((note) => note.id === id);
    if (found === undefined) throw noSuchNote();
    return { kind: 'note', note: await detailOf(caller, found) };
  };

export const noteToolOps = (caller: Caller, limits: HubToolLimits): NoteOps => ({
  noteCreate: noteCreate(caller, limits),
  noteUpdate: noteUpdate(caller, limits),
  noteArchive: noteArchive(caller),
  noteRead: noteRead(caller),
  noteList: noteList(caller),
  archivedNotesRead: archivedNotesRead(caller),
});
