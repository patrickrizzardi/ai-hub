import type { Embedder } from './embedder';

/*
 * Which of an agent's RELEVANCE rules a user's message calls for. One function: it embeds the
 * message, scores every rule, and returns the ids of the ones to send with their scores, best
 * first. Nothing here reads or writes the database and nothing here knows which session is asking;
 * context/relevanceRules.ts feeds it and sends what it returns.
 *
 * What makes a rule match: its DESCRIPTION is the lever. A rule is matched on `name: description
 * content`, and the description is the part that says when the rule applies, so write the situation
 * the rule applies to ("Applies when building anything that signs users in or checks who is
 * calling"), not a summary of what it says. The message "build the login endpoint" shares no word
 * with "Authentication standards" and still brings it up, because the match is on meaning.
 *
 * A rule that must never be missed is an ALWAYS rule. A match is a similarity ranking, and it can
 * miss: a rule whose situation the message names only in passing may score under the floor.
 *
 * How the choice is made: by rank, plus a floor and a margin, not one cutoff. On the tuning
 * fixture (server/test/relevanceFixture.ts) the absolute score of the right rule is not reliable
 * from message to message (for "build the login endpoint" the right rule scored 0.58 and two
 * unrelated rules 0.57 and 0.56), while its rank usually is. So a rule is chosen when it is one of
 * the best RELEVANCE_TOP_K, scores at least RELEVANCE_FLOOR, and is within RELEVANCE_MARGIN of the
 * best score of any rule. The floor is what lets a message that is about none of the rules (a joke,
 * a general question) choose nothing at all; the margin keeps a clear winner from dragging
 * followers in.
 *
 * Choosing generously is the intent. A rule sent without being needed costs a few hundred tokens,
 * once per session (it then stays in the conversation); a rule missed costs correctness. Whether a
 * rule was already sent in the session is not decided here: it is decided afterwards, by recording
 * what is chosen (sessions/ruleInjections.ts), so a rule already in the conversation keeps its
 * place in the ranking and the margin is always measured from the true best match.
 */

/*
 * The three numbers that decide. They are tuned on the fixture in server/test/relevanceFixture.ts
 * (its test fails when they stop fitting it) for ONE combination of model, quantization, pooling,
 * query prefix and rule text recipe: EMBEDDING_RECIPE in embedder.ts. Change any of those and the
 * stored vectors are stale (every rule is embedded again) AND these numbers must be tuned again.
 */
export const RELEVANCE_TOP_K = 3;
export const RELEVANCE_FLOOR = 0.54;
export const RELEVANCE_MARGIN = 0.12;

export interface RuleVectors {
  id: number;
  // unit-length vectors of the rule, one per chunk of its text
  vectors: Array<Float32Array>;
}

export interface RelevantRule {
  id: number;
  // the best similarity of any chunk of the rule to the message, in -1..1
  score: number;
}

// Vectors are unit length, so the dot product is the cosine similarity.
const similarity = (a: Float32Array, b: Float32Array): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
};

export const findRelevantRules = async (
  message: string,
  rules: Array<RuleVectors>,
  embedder: Pick<Embedder, 'embedQuery'>,
): Promise<Array<RelevantRule>> => {
  if (rules.length === 0 || message.trim() === '') return [];
  const query = await embedder.embedQuery(message);
  // best score first; equal scores keep a stable order by id, so the choice is deterministic
  const ranked = rules
    .map(({ id, vectors }) => ({
      id,
      score: Math.max(...vectors.map((vector) => similarity(query, vector))),
    }))
    .filter(({ score }) => Number.isFinite(score))
    .sort((a, b) => b.score - a.score || a.id - b.id);
  const best = ranked[0]?.score;
  if (best === undefined) return [];
  return ranked
    .slice(0, RELEVANCE_TOP_K)
    .filter(({ score }) => score >= RELEVANCE_FLOOR && score >= best - RELEVANCE_MARGIN);
};
