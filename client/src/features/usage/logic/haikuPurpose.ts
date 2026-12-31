import { capitalise } from '@/lib/words';
import { modelCallPurpose } from '@shared/validation/ModelCall';
import type { UsageRangeName } from '@shared/validation/UsageStats';

import { rulesTips } from './rules';

export const haikuPurposeWords = ['picker', 'naming'] as const;
export type HaikuPurposeWord = (typeof haikuPurposeWords)[number];

export const purposeOf = (word: string | null): HaikuPurposeWord =>
  haikuPurposeWords.find((purpose) => purpose === word) ?? 'picker';

export const callPurposeOf: Readonly<Record<HaikuPurposeWord, string>> = {
  picker: modelCallPurpose.RELEVANCE,
  naming: modelCallPurpose.SESSION_TITLE,
};

interface PurposeWords {
  readonly segment: string;
  readonly callsTile: string;
  readonly callsTip: string;
  readonly timedOutTip: string;
}

export const purposeWords: Readonly<Record<HaikuPurposeWord, PurposeWords>> = {
  picker: {
    segment: 'Relevance picker',
    callsTile: 'Picker calls',
    callsTip: rulesTips.calls,
    timedOutTip: rulesTips.timedOut,
  },
  naming: {
    segment: 'Session naming',
    callsTile: 'Naming calls',
    callsTip: 'One call for each session you start with your own message, while naming is on',
    timedOutTip: 'Calls that hit the cap; the session keeps the title made from its first message',
  },
};

export const namingTokensTip =
  'Input, cache write, cache read and output tokens of every call, and per answered call';

const namedWhen: Readonly<Record<UsageRangeName, string>> = {
  today: 'no session was named today',
  week: 'no session was named this week',
  last: 'no session was named last week',
  all: 'no session has been named',
};

export const namingNoneLine = (range: UsageRangeName, namingOn: boolean | null): string => {
  const none = namedWhen[range];
  return namingOn === false ? `Session naming is off, so ${none}.` : `${capitalise(none)}.`;
};

export const namingSettingName = 'Name new sessions with Haiku';

export const namingOnHint = (namingOn: boolean | null): string | null =>
  namingOn === true
    ? 'Naming is on: one call is made for each session you start with your own message.'
    : null;

export const namingAbout = (namingOn: boolean | null): ReadonlyArray<string> => [
  'Each naming call is its own record (modelCalls, purpose session-title): outcome, the cap, latency, tokens and the SDK’s estimated dollars.',
  `One call is made for each session you start with your own message, while Name new sessions with Haiku is on (Settings › Sessions). Sessions agents dispatch make none.${
    namingOn === null ? '' : ` Naming is ${namingOn ? 'on' : 'off'}.`
  }`,
  'A timed-out or errored call leaves the session with the title made from its first message.',
];
