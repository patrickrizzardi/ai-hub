import { describe, expect, test } from 'bun:test';
import {
  answerQuestion,
  markSent,
  noteMessageDelivered,
  openQuestion,
  questionsFor,
  untilAsked,
  withdrawQuestion,
} from './questions';

// Fresh session ids per row, so rows share no state through the module's maps.
const ids = (): { asker: string; other: string; answerer: string } => ({
  asker: crypto.randomUUID(),
  other: crypto.randomUUID(),
  answerer: crypto.randomUUID(),
});

const ask = (askerId: string, answererId: string, text = 'which file?') =>
  openQuestion({ askerId, askerName: 'Worker', answererId, text, attachmentIds: [] });

// Whether the promise has settled once the microtasks queued so far have run.
const settled = async (promise: Promise<unknown>): Promise<boolean> => {
  let done = false;
  promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  await Bun.sleep(0);
  return done;
};

const cases: Array<[string, () => Promise<unknown>, unknown]> = [
  [
    'a question is open for the session asked, and for no other',
    async () => {
      const s = ids();
      const opened = ask(s.asker, s.answerer);
      return [opened?.question.state, questionsFor(s.answerer).length, questionsFor(s.other)];
    },
    ['open', 1, []],
  ],
  [
    'an asker with a question open cannot open a second; another asker can',
    async () => {
      const s = ids();
      ask(s.asker, s.answerer);
      return [ask(s.asker, s.answerer, 'again?'), ask(s.other, s.answerer) === null];
    },
    [null, false],
  ],
  [
    'only the session asked can answer, and the asker gets the answer once',
    async () => {
      const s = ids();
      const question = ask(s.asker, s.answerer)?.question;
      if (question === undefined) throw new Error('not opened');
      const byOther = answerQuestion(question.id, s.other, 'wrong');
      const byAnswerer = answerQuestion(question.id, s.answerer, 'src/config.ts');
      const again = answerQuestion(question.id, s.answerer, 'twice');
      return [byOther, byAnswerer, again, await question.answer, questionsFor(s.answerer)];
    },
    [false, true, false, 'src/config.ts', []],
  ],
  [
    'a question sent as a message is delivered on its own messageDelivered, not on the send',
    async () => {
      const s = ids();
      const question = ask(s.asker, s.answerer)?.question;
      if (question === undefined) throw new Error('not opened');
      const sendId = crypto.randomUUID();
      markSent(question.id, sendId);
      const afterSend = question.state;
      noteMessageDelivered(crypto.randomUUID());
      const afterOther = question.state;
      noteMessageDelivered(sendId);
      return [afterSend, afterOther, question.state];
    },
    ['open', 'open', 'delivered'],
  ],
  [
    'an ask that hits its cap is withdrawn: no answer reaches it, and the asker may ask again',
    async () => {
      const s = ids();
      const question = ask(s.asker, s.answerer)?.question;
      if (question === undefined) throw new Error('not opened');
      const withdrawn = withdrawQuestion(question.id);
      const late = answerQuestion(question.id, s.answerer, 'too late');
      return [withdrawn, late, await settled(question.answer), ask(s.asker, s.answerer) !== null];
    },
    [true, false, false, true],
  ],
  [
    'a wait started while a question to it is open returns at once',
    async () => {
      const s = ids();
      ask(s.asker, s.answerer);
      const listening = untilAsked(s.answerer);
      const atOnce = await settled(listening.asked);
      listening.stop();
      return atOnce;
    },
    true,
  ],
  [
    'a waiting session hears a question asked of it, and not one asked of another session',
    async () => {
      const s = ids();
      const listening = untilAsked(s.answerer);
      const elsewhere = ask(s.asker, s.other);
      const beforeOwn = await settled(listening.asked);
      const own = ask(crypto.randomUUID(), s.answerer);
      const afterOwn = await settled(listening.asked);
      listening.stop();
      return [elsewhere?.heard, beforeOwn, own?.heard, afterOwn];
    },
    [false, false, true, true],
  ],
];

describe('the questions an agent asks the agent that dispatched it', () => {
  // High tier (a state machine). Bug caught, one row each: a question seen by the wrong session; a
  // second open question per asker, or one asker blocking another; an answer accepted from a
  // session that was not asked, or twice; a question marked delivered on the send rather than on
  // the SDK's messageDelivered; a withdrawn question still answerable, its asker still blocked from
  // asking again; a wait that sleeps through a question already open, or wakes for someone else's.
  test.each(cases)('%s', async (_name, scenario, expected) => {
    expect(await scenario()).toEqual(expected);
  });
});
