import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { transformersEmbedder } from '../relevance/embedder';
import type { Embedder } from '../relevance/embedder';
import { MODEL_DIMENSIONS } from '../relevance/model';
import type { RuleVectors } from '../relevance/findRelevantRules';

/*
 * The vectors of RELEVANCE rules (migration 20): measured in the background like a token count
 * (tokenCounts.ts), read by the per-turn hook (context/relevanceRules.ts).
 *
 * A rule needs embedding while its `embeddingModel` is not the embedder's recipe: null, because it
 * was never embedded or its text changed since (the database nulls both columns when name,
 * description or content change), or a recipe from an older model or text layout. Only RELEVANCE
 * rules are embedded. A vector is written only where the text is still the text that was embedded,
 * so a slow embedding of old text can never store a vector on a rule that was edited meanwhile.
 *
 * Saving a rule does not embed it: the row is saved with null columns and the count worker calls
 * embedMissing within a few seconds. Until then the rule is simply not matched. Embedding blocks
 * the event loop for its duration (about 20 ms for a short rule), so it is one rule at a
 * time, here and nowhere near a request handler.
 *
 * The columns are read and written with SQL, not through the Rule model, which does not declare
 * them (see migration 20).
 */

const BYTES_PER_VECTOR = MODEL_DIMENSIONS * Float32Array.BYTES_PER_ELEMENT;

// One buffer of all the rule's vectors, in order. Float32Array's byte order is the machine's, little
// endian on every platform the hub runs on.
export const packVectors = (vectors: Array<Float32Array>): Buffer => {
  const packed = new Float32Array(vectors.length * MODEL_DIMENSIONS);
  vectors.forEach((vector, i) => {
    packed.set(vector, i * MODEL_DIMENSIONS);
  });
  return Buffer.from(packed.buffer);
};

// The vectors in a stored buffer; an empty list for one that is not a whole number of vectors.
export const unpackVectors = (stored: Buffer): Array<Float32Array> => {
  if (stored.length === 0 || stored.length % BYTES_PER_VECTOR !== 0) return [];
  // copied, since a Buffer from the driver may sit at an offset that is not a multiple of 4
  const all = new Float32Array(
    stored.buffer.slice(stored.byteOffset, stored.byteOffset + stored.length),
  );
  return Array.from({ length: stored.length / BYTES_PER_VECTOR }, (_, i) =>
    all.slice(i * MODEL_DIMENSIONS, (i + 1) * MODEL_DIMENSIONS),
  );
};

interface EmbeddableRule {
  id: number;
  name: string;
  description: string;
  content: string;
}

const findStaleIds = async (recipe: string): Promise<Array<number>> => {
  const rows = await sequelize.query<{ id: number }>(
    `SELECT "id" FROM "rules"
     WHERE "trigger"->>'by' = 'RELEVANCE' AND "embeddingModel" IS DISTINCT FROM $1
     ORDER BY "id"`,
    { bind: [recipe], type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
};

const loadRule = async (id: number): Promise<EmbeddableRule | null> => {
  const [rule] = await sequelize.query<EmbeddableRule>(
    `SELECT "id", "name", "description", "content" FROM "rules" WHERE "id" = $1`,
    { bind: [id], type: QueryTypes.SELECT },
  );
  return rule ?? null;
};

// Stores the vectors where the rule's text is still the text they were made from; returns false
// when it changed under the embedding.
const storeVectors = async (
  rule: EmbeddableRule,
  vectors: Array<Float32Array>,
  recipe: string,
): Promise<boolean> => {
  const stored = await sequelize.query(
    `UPDATE "rules" SET "embedding" = $1, "embeddingModel" = $2
     WHERE "id" = $3 AND "name" = $4 AND "description" = $5 AND "content" = $6
     RETURNING "id"`,
    {
      bind: [packVectors(vectors), recipe, rule.id, rule.name, rule.description, rule.content],
      type: QueryTypes.SELECT,
    },
  );
  return stored.length === 1;
};

/*
 * Embeds every RELEVANCE rule that needs it, one at a time. A rule is named `embedding:id`; those
 * in `skip` are left alone this pass (the caller's way of resting a rule that keeps failing).
 * Returns how many rules it embedded and the names of those that failed, which are logged and
 * left without vectors. With nothing to embed it costs one query and never loads the model.
 */
export const embedMissing = async (
  skip: ReadonlySet<string> = new Set(),
  embedder: Embedder = transformersEmbedder,
): Promise<{ embedded: number; failed: Array<string> }> => {
  let embedded = 0;
  const failed: Array<string> = [];
  for (const id of await findStaleIds(embedder.recipe)) {
    const label = `embedding:${id}`;
    if (skip.has(label)) continue;
    try {
      const rule = await loadRule(id);
      if (rule === null) continue;
      const vectors = await embedder.embedRule(rule);
      if (await storeVectors(rule, vectors, embedder.recipe)) embedded += 1;
    } catch (error) {
      failed.push(label);
      console.error(`Embedding ${label} failed`, error);
    }
  }
  return { embedded, failed };
};

/*
 * The vectors of these rules, as the user's own: a rule that is not the user's, has none yet, or
 * was embedded with another recipe than `recipe` is left out (a vector of another recipe is not
 * comparable with this embedder's queries).
 */
export const loadRuleVectors = async (
  userId: number,
  ruleIds: Array<number>,
  recipe: string,
): Promise<Array<RuleVectors>> => {
  if (ruleIds.length === 0) return [];
  const rows = await sequelize.query<{ id: number; embedding: Buffer }>(
    `SELECT "id", "embedding" FROM "rules"
     WHERE "userId" = $1 AND "id" = ANY($2::bigint[]) AND "embeddingModel" = $3
       AND "embedding" IS NOT NULL`,
    { bind: [userId, ruleIds, recipe], type: QueryTypes.SELECT },
  );
  return rows
    .map((row) => ({ id: row.id, vectors: unpackVectors(row.embedding) }))
    .filter((rule) => rule.vectors.length > 0);
};
