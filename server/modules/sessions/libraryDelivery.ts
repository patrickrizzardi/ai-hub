import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type Session from '../../database/models/Session';
import { cleanupSessionHubTools, hubTools } from '../../../shared/validation/Claude';
import type { HubToolName } from '../../../shared/validation/Claude';
import type { LineContextBlock } from '../../../shared/validation/ContextBreakdown';
import type { LibraryItem, SessionMode } from '../../../shared/validation/Session';
import type { AgentView } from '../../../shared/validation/Agent';
import { buildLineContext } from '../claude/context/lineContext';
import { OBSERVER_TOOL } from '../../../shared/validation/Observer';
import {
  libraryItems,
  libraryNote,
  toDelivered,
  withLibraryNote,
} from '../claude/context/libraryNote';
import type { CurrentLibraryItem } from '../claude/context/libraryNote';
import { loadContextRows } from '../claude/context/loadContext';
import type { ContextRows } from '../claude/context/loadContext';
import { isCleanupSession } from '../notes/cleanups';
import { attempt, NoteError, succeed } from '../notes/errors';
import type { NoteResult } from '../notes/errors';
import { grantedHubTools } from '../org/reach';
import { verifierSessionGranted } from './hubGrant';

/*
 * How a change to the library reaches a session that is already running (claude/context/
 * libraryNote.ts says what the note is and why it is needed). Each message the hub hands a session
 * is compared with the library as it stands: what the session was last told is
 * sessions.deliveredLibrary (migration 58), the library now is read fresh by the caller, and what
 * differs is appended to the message as one note.
 *
 * Claiming is the decision, as recording a relevance rule is (ruleInjections.ts): one UPDATE that
 * sets the record to the library now only while it still holds what the caller read, so of two
 * messages racing for the same change exactly one carries the note, and a message that loses the
 * claim carries none. A session's messages already go through one at a time (sessionOrder.ts
 * inSessionOrder); the claim keeps the guarantee where that order does not reach. When handing the
 * message over then fails, the claim is released, which puts the record back, so a note that never
 * reached the agent is carried by the next message.
 *
 * A session from before the migration has no record (null): its first message after it stores the
 * library as it stands and carries no note, because nothing stored says what its prompt held, so
 * edits made before that message are never delivered to it.
 */

export interface LibraryClaim {
  // the note to append to the message; null when the claim only stored a first record
  note: string | null;
  // puts the record back, for a message that could not be handed over
  release: () => Promise<void>;
}

// Sets the record to `next` while it is `expected`; true when this call changed it.
const swap = async (
  sessionId: string,
  expected: ReadonlyArray<LibraryItem> | null,
  next: ReadonlyArray<LibraryItem> | null,
): Promise<boolean> => {
  const changed = await sequelize.query<{ id: string }>(
    `UPDATE "sessions" SET "deliveredLibrary" = $2::jsonb
     WHERE "id" = $1 AND "deliveredLibrary" IS NOT DISTINCT FROM $3::jsonb
     RETURNING "id"`,
    {
      bind: [
        sessionId,
        next === null ? null : JSON.stringify(next),
        expected === null ? null : JSON.stringify(expected),
      ],
      type: QueryTypes.SELECT,
    },
  );
  return changed.length > 0;
};

// What a message of the session carries of the library: null when there is nothing to carry or
// another message claimed it first. `told` is the record the caller read with the session.
export const claimLibrary = async (
  sessionId: string,
  told: ReadonlyArray<LibraryItem> | null,
  now: ReadonlyArray<CurrentLibraryItem>,
): Promise<LibraryClaim | null> => {
  const note = told === null ? null : libraryNote(told, now);
  if (told !== null && note === null) return null;
  const next = toDelivered(now);
  if (!(await swap(sessionId, told, next))) return null;
  return { note, release: async () => void (await swap(sessionId, next, told)) };
};

/*
 * The hub tools and org chart text the session stores for what it was last given, written when a
 * message finds either changed. Both are worked out fresh for every message (dispatch.ts); the
 * stored copies are what the session's context breakdown shows (sessionContext.ts). The org chart
 * text reaches the agent through the note, so the tools it is served and the text it is told cannot
 * disagree.
 */
export const refreshSeat = async (
  session: Session,
  granted: Array<HubToolName>,
  lineContext: Array<LineContextBlock>,
): Promise<void> => {
  const same =
    JSON.stringify(session.grantedHubTools) === JSON.stringify(granted) &&
    JSON.stringify(session.lineContext) === JSON.stringify(lineContext);
  if (!same) await session.update({ grantedHubTools: granted, lineContext });
};

export interface SessionLibrary {
  granted: Array<HubToolName>;
  lineContext: Array<LineContextBlock>;
  // the agent's runbooks and rules, which the turn's options are built from as well
  rows: ContextRows;
  items: Array<CurrentLibraryItem>;
}

/*
 * What a session's agent is served and told as everything stands now, read fresh: the hub tools its
 * org chart lines and attachments grant, the org chart text, and the definition, rules, runbooks and
 * always-on notes, the session's project's own items among them (`projectId`, the session's project,
 * null for none: loadContext.ts). The notes are the audience of `agent` (the session's own agent,
 * read from its stored record) for `userId` and `projectId` (notes/audience.ts): a note created,
 * edited or archived since the session began is an item that was added, changed or went. A session
 * moved to another project (change_project) is read with the project it
 * is in now, so the note tells it the old project's items no longer apply and quotes the new one's.
 * A consult session is served no hub tools and told nothing about its lines, since it can use
 * neither. A failed read of the rows (database error) is answered as the refusal `loadContextRows`
 * gives, never as a library missing its notes.
 */
/*
 * The hub tools a session is served: those its agent is granted (`granted`, readLibrary's); in a
 * notes cleanup session (notes/cleanups.ts), propose_notes_cleanup, which no agent's grant
 * includes; and in a session the hub launched to verify a card, the verifier's read-only tools
 * (hubGrant.ts verifierSessionGranted), which no agent's grant includes either. A consult session
 * is served none. In hubTools order.
 */
export const sessionGranted = async (
  granted: Array<HubToolName>,
  session: {
    userId: number;
    sessionId: string;
    agentId: number;
    consult: boolean;
    // an observer session (observers/): served suggest alone, whatever else its agent is granted
    observe?: boolean;
  },
): Promise<NoteResult<Array<HubToolName>>> => {
  if (session.consult) return succeed(granted);
  if (session.observe === true) return succeed(granted.filter((name) => name === OBSERVER_TOOL));
  const cleanup = await isCleanupSession(session.userId, session.sessionId, session.agentId);
  if (!cleanup.ok) return cleanup;
  const verifierReads = await attempt(async () => {
    try {
      return await verifierSessionGranted(session);
    } catch (error) {
      throw new NoteError("The session's verifications could not be read", 'failed', {
        cause: error,
      });
    }
  });
  if (!verifierReads.ok) return verifierReads;
  const served = new Set<string>([
    ...granted,
    ...(cleanup.value ? cleanupSessionHubTools : []),
    ...verifierReads.value,
  ]);
  return succeed(hubTools.filter((name) => served.has(name)));
};

export type LibraryKind = 'work' | 'consult' | 'observe';

export const libraryKindOf = (mode: SessionMode): LibraryKind =>
  mode === 'consult' || mode === 'observe' ? mode : 'work';

export const readLibrary = async (
  agent: AgentView,
  userId: number,
  kind: LibraryKind,
  projectId: number | null,
): Promise<NoteResult<SessionLibrary>> => {
  const consult = kind === 'consult';
  const [grant, lineContext, read] = await Promise.all([
    consult
      ? succeed<Array<HubToolName>>([])
      : attempt(async () => grantedHubTools(userId, agent.id, projectId)),
    consult ? [] : buildLineContext(agent, kind === 'observe' ? ['observe'] : undefined),
    loadContextRows(agent, projectId),
  ]);
  // the grant reads the session's project's runbooks too (read_runbook), so a failed read of them is
  // the same refusal as a failed read of the rows
  if (!grant.ok) return grant;
  if (!read.ok) return read;
  const granted = grant.value;
  const rows = read.value;
  const items = libraryItems({
    definition: agent.definition,
    rules: rows.rules,
    runbooks: rows.runbooks,
    lineContext,
    notes: rows.notes,
  });
  return succeed({ granted, lineContext, rows, items });
};

/*
 * Runs `send` with the message as the agent should get it: the text, then the library note when
 * this message claims one. `library` null (a new session, or a message with no words) claims
 * nothing. When `send` throws the note never reached the agent, so the claim is given back and the
 * next message carries it.
 */
export const carryingLibrary = async <T>(
  { sessionId, library }: { sessionId: string; library: LibraryAtMessage | null },
  text: string,
  send: (body: string) => Promise<T>,
): Promise<T> => {
  const claim = library === null ? null : await claimLibrary(sessionId, library.told, library.now);
  try {
    return await send(
      claim === null || claim.note === null ? text : withLibraryNote(text, claim.note),
    );
  } catch (error) {
    await claim?.release();
    throw error;
  }
};

// What a message knows of the library: what the session was last told, and what stands now.
export interface LibraryAtMessage {
  told: Array<LibraryItem> | null;
  now: Array<CurrentLibraryItem>;
}
