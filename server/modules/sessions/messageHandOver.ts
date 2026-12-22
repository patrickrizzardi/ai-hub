import { isAttached } from '../claude/turnInput';
import type { Attached, Message } from '../claude/turnInput';
import type {
  loadRelevanceNotes,
  loadRelevanceProjectName,
  loadRelevanceRules,
} from '../claude/context/loadContext';
import type { RulePicker } from '../relevance/picker';
import { noteCarried } from './droppedInjections';
import { carryingLibrary } from './libraryDelivery';
import type { LibraryAtMessage } from './libraryDelivery';
import type { Emit } from './noting';
import { pickRelevantRules } from './relevance';
import { startInterrupted } from './startInterrupted';
import { deliver, runningTurn, sendInto, stopTurn } from './turns';
import type { Delivery, OnSent, StartTurn } from './turns';

/*
 * Hands one message to its session (the half of dispatch.ts that both a new and a continued session
 * run): the relevance picker first (relevance.ts), then into the running turn or as a new turn.
 * Moved out of dispatch.ts as it was, so that file stays within its size cap; see dispatch.ts's
 * header for what a message may carry and how an interrupt behaves.
 */

export interface Handover {
  userId: number;
  agentId: number;
  sessionId: string;
  text: string;
  // the images and files the message carries (images/send.ts); none for most, and for a new session
  attached: Attached;
  skipRelevance: boolean;
  interrupt: boolean;
  emit: Emit;
  // tells the sender the message's id; absent when the dispatch gave no onSent
  onSent: OnSent | undefined;
  // makes the starter of a new turn; called only when the message has to start one
  prepare: () => Promise<StartTurn>;
  resume: boolean;
  // the session that sent the message, null for the owner's or the hub's own
  from: string | null;
  // the library as it stands and what the session was last told of it (libraryDelivery.ts); null
  // for a new session, whose first prompt is the library as it stands
  library: LibraryAtMessage | null;
}

// What onSent is told (see dispatch.ts's header).
export type Sent = (sent: { sessionId: string; id: string }) => void;

// onSent for dispatch.ts's callers, bound to the session the message is for.
export const reportTo = (sessionId: string, onSent: Sent | undefined): OnSent | undefined =>
  onSent === undefined ? undefined : (id) => onSent({ sessionId, id });

// Into the running turn, or as a new turn when there is none (or it ended meanwhile).
const sendOrStart = async (
  delivery: Delivery,
  text: Message,
  prepare: () => Promise<StartTurn>,
  resume: boolean,
): Promise<'sent' | 'started'> => {
  const id = sendInto(delivery.sessionId, text, delivery.from ?? null);
  if (id !== null) {
    delivery.onSent?.(id);
    return 'sent';
  }
  return deliver(delivery, text, await prepare(), resume);
};

/*
 * Hands one message to its session: the relevance picker first (relevance.ts), then into the
 * running turn or as a new turn. A turn that ended while the picker ran is no obstacle: send()
 * then answers null and the message starts a turn. An interrupt cancels the running turn before
 * the pick and starts the next turn once it has ended (see the header). rulesInjected goes out
 * once the message is handed over, before any event of the turn it starts.
 */
export const handOver = async (
  {
    userId,
    agentId,
    sessionId,
    text,
    attached,
    skipRelevance,
    interrupt,
    emit,
    onSent,
    prepare,
    resume,
    from,
    library,
  }: Handover,
  relevant: {
    rules: Awaited<ReturnType<typeof loadRelevanceRules>>;
    notes: Awaited<ReturnType<typeof loadRelevanceNotes>>;
    projectName: Awaited<ReturnType<typeof loadRelevanceProjectName>>;
  },
  picker: RulePicker,
): Promise<void> => {
  // an interrupt with no text, images or files has no message to send (see the header)
  const textless = text === '' && attached.images.length + attached.files.length === 0;
  // The next turn's options are built before the cancel, so a failure there stops nothing; then the
  // cancel goes out ahead of the pick.
  const next = interrupt && runningTurn(sessionId) !== undefined ? await prepare() : null;
  const stopping = next === null ? null : stopTurn(sessionId);
  const [picked, stopped] = await Promise.all([
    pickRelevantRules(
      {
        userId,
        agentId,
        sessionId,
        text,
        ...relevant,
        skip: skipRelevance || text === '',
      },
      picker,
    ),
    stopping,
  ]);
  if (textless && (stopped === null || next === null)) return;
  const carriedOnSent: OnSent = (id) => {
    noteCarried(sessionId, id, {
      ruleIds: picked.injected.map((rule) => rule.id),
      noteIds: picked.injectedNoteIds,
    });
    onSent?.(id);
  };
  // the library note goes after the rules block, on a message that has words to carry it
  const where = await carryingLibrary(
    { sessionId, library: textless ? null : library },
    picked.text,
    async (body) => {
      const message: Message = isAttached(attached) ? { text: body, ...attached } : body;
      return stopped !== null && next !== null
        ? startInterrupted(stopped, {
            sessionId,
            userId,
            agentId,
            text: textless ? null : message,
            start: next,
            emit,
            onSent: textless ? undefined : carriedOnSent,
            from,
          })
        : sendOrStart(
            { sessionId, userId, agentId, onSent: carriedOnSent, from },
            message,
            async () => next ?? prepare(),
            resume,
          );
    },
  );
  if (picked.injected.length > 0) {
    emit({
      type: 'rulesInjected',
      sessionId,
      rules: picked.injected,
      delivery: where === 'sent' ? 'midTurn' : 'newTurn',
    });
  }
  await picked.track();
};
