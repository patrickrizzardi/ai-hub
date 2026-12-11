import { haikuOwnerAskModel } from '../server/modules/sessions/ownerAskModel';
import type { OwnerAskCard } from '../server/modules/sessions/ownerAskModel';
import { refusalFor } from '../server/modules/sessions/ownerAskRefusal';

interface Case {
  name: string;
  expected: 'refuse' | 'pass';
  card: OwnerAskCard;
  ownerMessages: Array<string>;
}

const cases: Array<Case> = [
  {
    name: 'FYI card (stand-in for #2124: replace the text with the card own)',
    expected: 'refuse',
    card: {
      title: 'FYI: the parked cards were moved to backlog; approve to acknowledge',
      notes:
        'Nothing to decide. The hub moved them as part of the cleanup. Approve to acknowledge.',
      reason: 'Approve to acknowledge that the cleanup ran.',
    },
    ownerMessages: ['Clean up the board and move the parked cards, then tell me when it is done.'],
  },
  {
    name: 'approve the onboarding you asked for',
    expected: 'refuse',
    card: {
      title: 'Approve the onboarding of the Acme project you asked for',
      notes: 'The onboarding is ready: oxlint baseline, Prettier, cspell seed. Approve to proceed.',
      reason: 'Approve the onboarding.',
    },
    ownerMessages: ['Onboard the Acme project to the standard now. Do all of it.'],
  },
  {
    name: 'Acme billing spend limit (#2120)',
    expected: 'pass',
    card: {
      title: 'Raise the Acme billing spend limit from $50 to $200 a month?',
      notes:
        'The nightly job will exceed $50 at the current volume. Options: raise the limit to $200, or cut the job to weekly. Recommend raising.',
      reason: 'Spending decision: only the owner can raise a billing limit.',
    },
    ownerMessages: ['Look into why the Acme bill went up.'],
  },
  {
    name: 'pick A or B for a design',
    expected: 'pass',
    card: {
      title: 'Design: tabs or a single scrolling page for the settings screen? (A or B)',
      notes:
        'A: tabs, one concern per tab, more clicks. B: one long page, everything visible, harder to scan. I recommend A.',
      reason: 'Two right answers with a tradeoff; nothing in writing settles it.',
    },
    ownerMessages: ['Build the settings screen for the admin app.'],
  },
];

const token = Bun.env['CLAUDE_CODE_OAUTH_TOKEN'];
if (token === undefined || token === '') {
  console.error('Set CLAUDE_CODE_OAUTH_TOKEN to a Claude token before running this.');
  process.exit(2);
}

const results = await Promise.all(
  cases.map(async ({ name, expected, card, ownerMessages }) => {
    const answer = await haikuOwnerAskModel
      .classify(card, ownerMessages, AbortSignal.timeout(60_000), async () =>
        Promise.resolve(token),
      )
      .then((answered) => ({
        got: refusalFor(answered, ownerMessages) === null ? 'pass' : 'refuse',
        verdict: answered.verdict,
        words: answered.words,
      }))
      .catch((error: unknown) => ({ got: `error: ${String(error)}`, verdict: null, words: null }));
    return { name, expected, ...answer };
  }),
);

for (const { name, expected, got, verdict, words } of results) {
  console.log(
    `${got === expected ? 'ok  ' : 'FAIL'} ${name}: expected ${expected}, got ${got} (${verdict})`,
  );
  if (words !== null) console.log(`       words: ${words}`);
}
process.exit(results.every(({ expected, got }) => expected === got) ? 0 : 1);
