import { beforeAll, describe, expect, test } from 'bun:test';
import { transformersEmbedder } from '../modules/relevance/embedder';
import { findRelevantRules } from '../modules/relevance/findRelevantRules';
import type { RuleVectors } from '../modules/relevance/findRelevantRules';
import { fixtureMessages, fixtureRules, longRule, longRuleMessage } from './relevanceFixture';

/*
 * RELEVANCE matching against the real embedding model (no mock: the model, the rule text recipe,
 * the query prefix and the constants in findRelevantRules.ts only mean something together), over
 * the tuning fixture in relevanceFixture.ts. High tier (a ranking contract; a miss is a rule the
 * agent silently never gets). It needs the model files the image bakes in (/opt/models), and takes
 * a few seconds. No database and no harness.
 *
 * One row per message, as a table so the failing message is named: the rows are the edge cases of
 * one contract (what the constants select), not separate behaviours.
 */

const LIVENESS = 60_000;

let vectors: Array<RuleVectors>;
const nameOf = (id: number): string => fixtureRules[id - 1]?.name ?? `#${id}`;

beforeAll(async () => {
  vectors = [];
  for (const [i, rule] of fixtureRules.entries()) {
    vectors.push({ id: i + 1, vectors: await transformersEmbedder.embedRule(rule) });
  }
}, LIVENESS);

describe('the rules a message brings up', () => {
  // Bug caught: a change to the model, its quantization, the pooling, the query prefix, the rule
  // text recipe or the constants after which a message no longer brings up the rule it is about
  // ("build the login endpoint" must bring up "Authentication standards", though they share no
  // word), a message about several rules loses one of them, or a message about no rule (a joke, a
  // question about the time in Tokyo) brings up rules that are then injected for nothing.
  test.each(fixtureMessages)(
    '$kind: $message',
    async ({ message, brings, tolerated = [] }) => {
      const chosen = (await findRelevantRules(message, vectors, transformersEmbedder)).map(
        ({ id }) => nameOf(id),
      );
      for (const name of brings) expect(chosen).toContain(name);
      if (brings.length === 0) {
        expect(chosen.filter((name) => !tolerated.includes(name))).toEqual([]);
      }
    },
    LIVENESS,
  );

  // Bug caught: a rule longer than the model's 512-token input embedded as its first 512 tokens
  // only, so a message about something said at its end never brings it up (the model cuts the rest
  // off without a word).
  test(
    'a rule far past the input limit is matched on its last paragraph too',
    async () => {
      const chunks = await transformersEmbedder.embedRule(longRule);
      expect(chunks.length).toBeGreaterThan(1);
      const chosen = await findRelevantRules(
        longRuleMessage,
        [{ id: 1, vectors: chunks }],
        transformersEmbedder,
      );
      expect(chosen.map(({ id }) => id)).toEqual([1]);
      // the same rule keeping only what the model would have read of it matches nothing
      const truncated = await findRelevantRules(
        longRuleMessage,
        [{ id: 1, vectors: chunks.slice(0, 1) }],
        transformersEmbedder,
      );
      expect(truncated).toEqual([]);
    },
    LIVENESS,
  );
});
