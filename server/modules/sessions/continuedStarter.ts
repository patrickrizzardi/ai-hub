import type Session from '../../database/models/Session';
import type { ContextRows } from '../claude/context/loadContext';
import { loadContextRows } from '../claude/context/loadContext';
import type { HubToolSet } from '../claude/tools';
import type { findAgent } from '../library/agents';
import { LibraryError } from '../library/errors';
import { unwrapNote } from '../notes/errors';
import type { SessionLibrary } from './libraryDelivery';
import type { Emit } from './noting';
import { firstMessageToRevive } from './handOffRevival';
import { sessionTitle } from './newSession';
import { buildRunOptions } from './runOptions';
import { ownedSession } from './sessions';
import { sessionPlace } from './sessionPlace';
import { turnStarter } from './turnStarter';
import type { Runner } from './turnStarter';
import type { StartTurn } from './turns';

export const gone = (): LibraryError =>
  new LibraryError("This session's agent or project no longer exists", 'notFound');

/*
 * What a turn started for a continued session runs with, as the message that starts it reads it
 * (dispatch.ts): the session's folder is read from its row each time (the run that ended meanwhile
 * may have moved the session, change_project), and this turn starts where it was moved to, not
 * where the session was when the message arrived, with that project's rules and runbooks (its glob
 * rules are the turn's hook). The message's own note and relevance pick stay those of the project
 * it arrived in; the next message's note tells the session what the move changed.
 */
export interface ContinuedStarterInput {
  userId: number;
  session: Session;
  agent: Awaited<ReturnType<typeof findAgent>>;
  lineContext: SessionLibrary['lineContext'];
  rows: ContextRows;
  attach: (sessionId: string) => Emit;
  // a session from before titles has none stored; it gets one made the same way, not saved
  titleFallback: string;
  // the session's hub tools bound to it, or null when none are granted (dispatch.ts hubToolsOf)
  hubTools: () => Promise<HubToolSet | null>;
}

const startedWithFirstMessage = (start: StartTurn, firstMessage: string): StartTurn => {
  let opened = false;
  return (prompt, resume, carried, ids) => {
    if (opened || !resume) return start(prompt, resume, carried, ids);
    opened = true;
    const blocks = [firstMessage, ...[prompt].flat()];
    return start(blocks, false, carried, ids);
  };
};

export const continuedStarter = async (
  {
    userId,
    session,
    agent,
    lineContext,
    rows,
    attach,
    titleFallback,
    hubTools,
  }: ContinuedStarterInput,
  runner: Runner,
): Promise<StartTurn> => {
  const sessionId = session.id;
  const current = await ownedSession(userId, sessionId);
  const place = await sessionPlace(userId, agent.id, current);
  if (place === null) throw gone();
  const turnRows =
    current.projectId === session.projectId
      ? rows
      : unwrapNote(await loadContextRows(agent, current.projectId));
  const revival = await firstMessageToRevive(userId, current);
  const start = turnStarter(
    {
      sessionId,
      userId,
      options: await buildRunOptions(
        agent,
        place.cwd,
        session.title ?? sessionTitle(titleFallback),
        {
          sessionId,
          hubTools: session.mode === 'consult' ? null : await hubTools(),
          lineContext,
          mode: current.mode,
          rows: turnRows,
          gitDir: place.gitDir,
        },
      ),
      mode: current.mode,
      emit: attach(sessionId),
      scratch: current.noProject,
    },
    runner,
  );
  return revival === null ? start : startedWithFirstMessage(start, revival);
};
