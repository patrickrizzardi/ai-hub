/*
 * The questions a dispatched agent asks the agent that dispatched it (ask_agent), until they are
 * answered (answer_agent) or withdrawn (hubOps.ts, or a take-back in handover.ts, which ends the
 * asker's call). The asker's call stays open the whole time, so a question lives exactly as long
 * as that call.
 *
 * A question is `open` until it reaches the answerer's model, then `delivered`. It reaches it in a
 * wait_for_agents result, which the answerer reads as soon as the call returns, or in a hub message:
 * a message sent into a running run is delivered when the SDK reports messageDelivered for it, never
 * on the send, since a run blocked in a long tool call takes it only at its next tool boundary; a
 * message that starts a new run of an idle answerer is its first message, which the SDK reports no
 * messageDelivered for, and is marked delivered once that run has started (hubOps.ts). Either way
 * it stays answerable until it is answered or withdrawn.
 *
 * Each asker has at most one question open. A question addressed to a session wakes every
 * untilAsked of that session, so a wait_for_agents of the answerer returns early with it, and an
 * untilAsked started while one is open resolves at once, so no wait sleeps through a question.
 *
 * Process memory only: a hub restart ends every run, and with it every ask.
 */

export interface Question {
  id: string;
  askerId: string;
  // the asker's agent name, for the answerer to read
  askerName: string;
  answererId: string;
  text: string;
  // the ids of the attachments the question carried, as copies in the answerer's session, in the
  // order they rode in the message; kept so a hand-off can copy them again for the successor
  attachmentIds: Array<string>;
  state: 'open' | 'delivered';
  // resolves with the answer; never rejects, and stays pending when the question is withdrawn
  answer: Promise<string>;
  // aborted when the question is withdrawn, so an asker withdrawn by someone else stops waiting
  withdrawn: AbortSignal;
  // set before `withdrawn` aborts when the owner took the asker back from the answerer
  takenBack: boolean;
}

interface Entry {
  question: Question;
  resolve: (answer: string) => void;
  withdraw: AbortController;
}

const questions = new Map<string, Entry>();
// the id a hub message carrying a question was sent under, to its question's id
const sends = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();

// The questions open for this answerer, oldest first.
export const questionsFor = (answererId: string): Array<Question> =>
  [...questions.values()]
    .map((entry) => entry.question)
    .filter((question) => question.answererId === answererId);

// Whether this session has a question open that it asked and nobody has answered (an asker has at
// most one): the `asking` of its view (shared/validation/Session.ts).
export const isAsking = (sessionId: string): boolean => {
  for (const entry of questions.values()) if (entry.question.askerId === sessionId) return true;
  return false;
};

export const askingSessionIds = (): Array<string> => [
  ...new Set([...questions.values()].map((entry) => entry.question.askerId)),
];

const close = (id: string): void => {
  questions.delete(id);
  for (const [sendId, questionId] of sends) if (questionId === id) sends.delete(sendId);
};

/*
 * Opens the asker's question; null when the asker already has one open. heard: a wait of the
 * answerer was listening (untilAsked) and returns with it, so it needs no hub message.
 */
export const openQuestion = (input: {
  askerId: string;
  askerName: string;
  answererId: string;
  text: string;
  attachmentIds: Array<string>;
}): { question: Question; heard: boolean } | null => {
  for (const entry of questions.values()) {
    if (entry.question.askerId === input.askerId) return null;
  }
  const { promise, resolve } = Promise.withResolvers<string>();
  const withdraw = new AbortController();
  const question: Question = {
    id: crypto.randomUUID(),
    ...input,
    state: 'open',
    answer: promise,
    withdrawn: withdraw.signal,
    takenBack: false,
  };
  questions.set(question.id, { question, resolve, withdraw });
  const waiting = [...(listeners.get(input.answererId) ?? [])];
  for (const wake of waiting) wake();
  return { question, heard: waiting.length > 0 };
};

/*
 * Resolves when a question to this answerer is open: at once when one already is, else when the
 * next one is asked. stop() ends the listening; call it once the caller is done.
 */
export const untilAsked = (answererId: string): { asked: Promise<void>; stop: () => void } => {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  if (questionsFor(answererId).length > 0) {
    resolve(undefined);
    return { asked: promise, stop: (): void => undefined };
  }
  const wake = (): void => {
    resolve(undefined);
  };
  const set = listeners.get(answererId) ?? new Set<() => void>();
  listeners.set(answererId, set);
  set.add(wake);
  return {
    asked: promise,
    stop: () => {
      set.delete(wake);
      if (set.size === 0 && listeners.get(answererId) === set) listeners.delete(answererId);
    },
  };
};

// The answerer has read it (a wait returned it).
export const markDelivered = (id: string): void => {
  const entry = questions.get(id);
  if (entry !== undefined) entry.question.state = 'delivered';
};

// A hub message carrying the question was sent into the answerer's run under this id.
export const markSent = (id: string, sendId: string): void => {
  if (questions.has(id)) sends.set(sendId, id);
};

// The SDK's messageDelivered for a message sent into a run (claude/execute.ts).
export const noteMessageDelivered = (sendId: string): void => {
  const id = sends.get(sendId);
  if (id === undefined) return;
  sends.delete(sendId);
  markDelivered(id);
};

// Answers the question; false when no question with this id is open for this answerer.
export const answerQuestion = (id: string, answererId: string, text: string): boolean => {
  const entry = questions.get(id);
  if (entry?.question.answererId !== answererId) return false;
  close(id);
  entry.resolve(text);
  return true;
};

// The questions open for `from` are open for `to` from now on (a hand-off, handOff.ts): the same
// question, so its asker's call goes on waiting and `to` answers it. They go back to open, since
// `to` has read none of them; the moved questions are returned. Their attachmentIds still name the
// copies in `from`'s session: the caller copies them for `to` and records those (setAttachmentIds). A wait of `to` listening for
// questions (untilAsked) is woken, as for a new one.
export const moveQuestions = (from: string, to: string): Array<Question> => {
  const moved: Array<Question> = [];
  for (const { question } of questions.values()) {
    if (question.answererId !== from) continue;
    question.answererId = to;
    question.state = 'open';
    moved.push(question);
  }
  if (moved.length > 0) for (const wake of [...(listeners.get(to) ?? [])]) wake();
  return moved;
};

// Records the copies of a question's attachments that now stand in its answerer's session.
export const setAttachmentIds = (id: string, attachmentIds: Array<string>): void => {
  const entry = questions.get(id);
  if (entry !== undefined) entry.question.attachmentIds = attachmentIds;
};

// The asker stopped waiting (its cap ran out, or its run ended), or the owner took the asker back
// from the session asked (handover.ts): the question is gone. false when it was not open, because it
// had been answered.
export const withdrawQuestion = (id: string, takenBack = false): boolean => {
  const entry = questions.get(id);
  if (entry === undefined) return false;
  entry.question.takenBack = takenBack;
  close(id);
  entry.withdraw.abort();
  return true;
};
