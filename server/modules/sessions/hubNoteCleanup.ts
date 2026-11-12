import type { HubToolLimits } from '../claude/tools/settings';
import type { NoteCleanupOps } from '../claude/tools/noteOps';
import { findAudienceNotes } from '../notes/audience';
import { noteBudgetUse } from '../notes/budget';
import { resolveChanges, useAfter } from '../notes/cleanupChanges';
import { isCleanupSession, storeProposal } from '../notes/cleanups';
import { HubToolError } from '../claude/tools/contract';
import { viewsOfAttributes } from '../notes/notes';
import { assertBodyWithinLimit, measured, orRefuse, rolesHeldBy, scopeOf } from './hubNotes';
import type { Caller } from './hubNotes';

/*
 * The propose_notes_cleanup op (shared/validation/NoteCleanup.ts, notes/cleanups.ts); the owner's
 * start of a cleanup session is noteCleanupStart.ts. The user, the agent and the project come from
 * the calling session's record (the user and agent fixed when its ops were built, the project read
 * from the session row on every call), never from the tool's input. The grant is checked on every
 * call: the session must still be a cleanup session of this agent. It writes the proposal and no note.
 */

// Refuses once the calling session is not a notes cleanup session of its agent, whatever it was served.
const stillInCleanupSession = async (caller: Caller): Promise<void> => {
  if (!orRefuse(await isCleanupSession(caller.userId, caller.sessionId, caller.agentId))) {
    throw new HubToolError(
      'propose_notes_cleanup is only available in a notes cleanup session, which the owner starts from the Notes page. It proposes nothing here.',
    );
  }
};

/*
 * Cheapest checks first: the grant, the changes' shape against the audience (resolveChanges), then
 * the slow ones: each merged text's token count (one meter call per merge, together) and its body
 * limit. Measured counts and the before/after budget are stored with the proposal.
 * O(audience + merges) work; nothing is saved by a refused call.
 */
const notesCleanupPropose =
  (caller: Caller, limits: HubToolLimits): NoteCleanupOps['notesCleanupPropose'] =>
  async (input) => {
    await stillInCleanupSession(caller);
    const scope = await scopeOf(caller);
    const [audienceRows, heldRoles] = await Promise.all([
      findAudienceNotes(scope),
      rolesHeldBy(caller),
    ]);
    const audience = await viewsOfAttributes(orRefuse(audienceRows));
    const resolved = orRefuse(
      resolveChanges(input.changes, {
        agentId: caller.agentId,
        projectId: scope.projectId,
        audience,
        heldRoles,
      }),
    );
    const merges = resolved.changes.flatMap((change) => (change.kind === 'merge' ? [change] : []));
    const counts = await Promise.all(
      merges.map(async (merge) => {
        const { bodyTokens, ...cost } = await measured(caller.userId, merge, limits.waitMs);
        assertBodyWithinLimit(bodyTokens);
        return cost;
      }),
    );
    const changes = resolved.changes.map((change) => {
      if (change.kind !== 'merge') return change;
      const cost = counts[merges.indexOf(change)];
      return {
        ...change,
        headerTokens: cost?.headerTokens ?? null,
        contentTokens: cost?.contentTokens ?? null,
      };
    });
    const use = orRefuse(await noteBudgetUse(scope));
    const after = Math.max(
      0,
      useAfter(
        use.usedTokens,
        changes,
        { agentId: caller.agentId, audience, heldRoles },
        counts.map((cost) => cost.headerTokens),
      ),
    );
    const view = orRefuse(
      await storeProposal(caller.userId, caller.sessionId, caller.agentId, {
        summary: input.summary ?? null,
        changes,
        versions: resolved.versions,
        budget: { tokens: use.budgetTokens, before: use.usedTokens, after },
      }),
    );
    return {
      cleanupId: view.id,
      changeCount: changes.length,
      noteCount: view.notes.length,
      budget: { tokens: use.budgetTokens, before: use.usedTokens, after },
    };
  };

export const noteCleanupOps = (caller: Caller, limits: HubToolLimits): NoteCleanupOps => ({
  notesCleanupPropose: notesCleanupPropose(caller, limits),
});
