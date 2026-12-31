import { callHaiku } from '../relevance/haikuCall';
import { PICKER_MODEL, pickerFolder } from '../relevance/haikuPicker';
import type { PickUsage } from '../relevance/picker';
import { cutCodePoints } from '../cutCodePoints';

/*
 * The model call behind session naming (sessionNamer.ts): one Haiku call that turns the first
 * message of a session into a short title. SessionTitleModel is the seam, as RulePicker is for the
 * relevance picker: a test replaces haikuTitleModel (test/harness.ts), and what the hub does with the
 * answer stays the real code. The call runs on the picker's plumbing (relevance/haikuCall.ts), on
 * the picker's model and in the picker's empty folder.
 *
 * What the model answers is untrusted: parseTitle (sessionNamer.ts) validates it.
 */

// How long a title may take before the session keeps its first-message title. Longer than the
// picker's cap, because nothing waits for a title: the session started long before.
export const TITLE_CALL_TIMEOUT_MS = 15_000;

// How much of the first message the model reads. A title needs the opening, not a pasted log, and
// every character is usage on the owner's subscription.
export const TITLE_CALL_INPUT_CHARACTERS = 2000;

export const TITLE_CALL_INSTRUCTIONS =
  "You name a chat session. The user's first message arrives inside <message> tags. Answer with " +
  "a title for the session that says what the message is about, in the message's language. " +
  'Aim for 1 to 5 words, and use up to 8 when that is what it takes to say it completely: the ' +
  'title must be a complete phrase and never end on a connecting word such as "and", "to", "of", ' +
  '"with" or "for". Plain words: no quotes, no trailing punctuation, no explanation. Answer with ' +
  'the title only.';

// Given, the CLI spends no second call of its own on naming the session.
const TITLE = 'Session title';

// What one title call answered and used.
export interface TitleAnswer {
  text: string;
  // the model id that answered, as the SDK names it; null when it named none
  model: string | null;
  usage: PickUsage | null;
}

// A failure that still knows what the call used, such as a call that ended in an error.
export class TitleFailure extends Error {
  override readonly name = 'TitleFailure';
  constructor(
    message: string,
    readonly model: string | null,
    readonly usage: PickUsage | null,
  ) {
    super(message);
  }
}

export interface SessionTitleModel {
  // the model a usage row names when the call itself named none
  model: string;
  timeoutMs: number;
  // `token` gives the Claude token the call runs on; it throws when it has no answer, and it
  // stops when `signal` aborts
  title: (
    message: string,
    signal: AbortSignal,
    token: () => Promise<string>,
  ) => Promise<TitleAnswer>;
}

const title = async (
  message: string,
  signal: AbortSignal,
  token: () => Promise<string>,
): Promise<TitleAnswer> => {
  const called = await callHaiku({
    token: await token(),
    model: PICKER_MODEL,
    systemPrompt: TITLE_CALL_INSTRUCTIONS,
    prompt: `<message>\n${cutCodePoints(message, TITLE_CALL_INPUT_CHARACTERS).text}\n</message>`,
    cwd: pickerFolder(),
    title: TITLE,
    signal,
    // nobody waits on a title, and a warm replacement would idle a CLI for 10 minutes per session
    warm: false,
  });
  if (called === null) throw new TitleFailure('The title call ended without a result', null, null);
  const { message: result, model, usage } = called;
  if (result.subtype !== 'success') {
    throw new TitleFailure(`The title call ended ${result.subtype}`, model, usage);
  }
  return { text: result.result, model, usage };
};

export const haikuTitleModel: SessionTitleModel = {
  model: PICKER_MODEL,
  timeoutMs: TITLE_CALL_TIMEOUT_MS,
  title,
};
