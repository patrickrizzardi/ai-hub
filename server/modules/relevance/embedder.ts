import {
  MODEL_DIMENSIONS,
  MODEL_DIRECTORY,
  MODEL_DTYPE,
  MODEL_ID,
  MODEL_MAX_TOKENS,
  MODEL_REVISION,
  MODELS_DIR,
} from './model';

/*
 * Turns text into vectors, behind a two-method interface so the model can be swapped later: the
 * retriever (findRelevantRules.ts) and the background step that stores a rule's vectors
 * (library/ruleEmbeddings.ts) see only `Embedder`.
 *
 * The model is bge-small-en-v1.5 on the ONNX CPU backend (@huggingface/transformers), run inside
 * the hub's own process, 8-bit weights, CLS pooling, normalized, 384 dimensions. It loads on first
 * use, once per process (about 0.2 s and 230 MB of memory), from files baked into the image
 * (model.ts); remote models are off, so a request can never download anything.
 *
 * Inference blocks the event loop while it runs: about 5 ms for a short message, 35 ms for a
 * 300-word one, and a batch of rules adds up, which is why rules are embedded one at a time and
 * in the background, never inside a request.
 *
 * Which text is embedded:
 *  - a rule: `name: description content`, all three, in one string. The content raised the
 *    separation between rules a lot over the header alone. A rule too long for the model's input
 *    (512 tokens) is cut into chunks, each carrying the same `name: description` in front, and is
 *    stored as one vector per chunk (at most MAX_CHUNKS, so the first ~6,000 tokens count; see
 *    "Rules over 512 tokens" in .claude/plans/parked.md).
 *  - a message: QUERY_PREFIX, then the message. The prefix is the model's own instruction for
 *    search queries and goes on the message only, never on a rule. A message over 512 tokens is
 *    cut off by the tokenizer and only its start is matched, which is acceptable: the start of a
 *    message says what it is about.
 */

// What the vectors a rule is stored with are tied to: the model, its weights, pooling, the text
// recipe above and the chunking. A stored vector is compared with a query only when its recipe is
// this exact string. Bump the trailing version whenever any of those changes; every rule is then
// embedded again and the constants in findRelevantRules.ts must be tuned again on its fixture.
export const EMBEDDING_RECIPE = `${MODEL_ID}@${MODEL_REVISION.slice(0, 8)} ${MODEL_DTYPE} cls normalized; rule=name: description content; chunks=${MODEL_MAX_TOKENS}/v1`;

export interface Embedder {
  // the recipe string stored beside every vector this embedder makes
  readonly recipe: string;
  // the vector of a user's message, unit length
  embedQuery: (message: string) => Promise<Float32Array>;
  // the vectors of a rule, unit length, one per chunk of its text (one for any rule that fits)
  embedRule: (rule: {
    name: string;
    description: string;
    content: string;
  }) => Promise<Array<Float32Array>>;
}

const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

const MAX_CHUNKS = 16;

// What the model adds to every input: [CLS] in front and [SEP] behind.
const SPECIAL_TOKENS = 2;

// The tokenizer and the model, as far as they are used here. Typed here, not with the library's
// own types: those are overloaded over every model family and cost the type checker far more
// than they give. A tokenizer is called on a text and returns the model's inputs.
interface Embedding {
  tokenize: (text: string) => object;
  countTokens: (text: string) => number;
  // runs the model: the vector of the first ([CLS]) token, not yet normalized
  run: (inputs: object) => Promise<Float32Array>;
}

// Set while loading and kept once loaded, so concurrent first calls share one load. A failed load
// is forgotten, so the next call tries again.
let loading: Promise<Embedding> | null = null;

const loadEmbedding = async (): Promise<Embedding> => {
  // imported here, not at the top: the library pulls in the native runtime, which a hub with no
  // RELEVANCE rule should never pay for
  const { env, AutoModel, AutoTokenizer } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = MODELS_DIR;
  // Loaded from a plain local directory by the two classes, not by model id through pipeline() and
  // the library's cache: with remote models off, the library looks for a cached model's files
  // under the repository's default revision, and the files the image holds are pinned to another.
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(MODEL_DIRECTORY),
    AutoModel.from_pretrained(MODEL_DIRECTORY, { dtype: MODEL_DTYPE }),
  ]);
  return {
    // truncation cuts the input at the model's limit, silently
    tokenize: (text) => tokenizer(text, { truncation: true }),
    countTokens: (text) => tokenizer.encode(text, { add_special_tokens: false }).length,
    run: async (inputs) => {
      const output = (await model(inputs)) as { last_hidden_state: { data: ArrayLike<number> } };
      return Float32Array.from(output.last_hidden_state.data).slice(0, MODEL_DIMENSIONS);
    },
  };
};

const embedding = async (): Promise<Embedding> => {
  loading ??= loadEmbedding().catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
};

// Runs are one at a time: two at once would only double the memory and the stall.
let queue: Promise<unknown> = Promise.resolve();
const exclusive = async <T>(work: () => Promise<T>): Promise<T> => {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
};

// Scales a vector to length 1, so a dot product of two of them is their cosine similarity.
const unit = (vector: Float32Array): Float32Array => {
  const length = Math.hypot(...vector);
  return length === 0 ? vector : vector.map((x) => x / length);
};

const embedText = async (text: string): Promise<Float32Array> => {
  const { tokenize, run } = await embedding();
  return unit(await run(tokenize(text)));
};

/*
 * Cuts `content` into pieces of at most `budget` tokens, counted by `count`: whole lines packed
 * together where they fit, a line longer than the budget cut at words, a word longer than the
 * budget cut in half until its pieces fit. Pieces are joined back with what they were split on, so
 * a piece reads as the text it came from.
 */
export const splitByTokens = (
  content: string,
  budget: number,
  count: (text: string) => number,
): Array<string> => {
  const pieces: Array<string> = [];
  let current = '';
  let currentTokens = 0;
  const flush = (): void => {
    if (current !== '') pieces.push(current);
    current = '';
    currentTokens = 0;
  };
  const add = (part: string, separator: string): void => {
    const tokens = count(part);
    if (current !== '' && currentTokens + tokens > budget) flush();
    current = current === '' ? part : `${current}${separator}${part}`;
    currentTokens += tokens;
  };
  const addWord = (word: string): void => {
    if (count(word) <= budget || word.length < 2) {
      add(word, ' ');
      return;
    }
    const middle = Math.floor(word.length / 2);
    addWord(word.slice(0, middle));
    addWord(word.slice(middle));
  };

  for (const line of content.split('\n')) {
    if (count(line) <= budget) {
      add(line, '\n');
      continue;
    }
    // an oversized line stands on its own pieces, so it is never joined to a neighbour
    flush();
    for (const word of line.split(/\s+/).filter((w) => w !== '')) addWord(word);
    flush();
  }
  flush();
  return pieces;
};

const embedRule: Embedder['embedRule'] = async ({ name, description, content }) => {
  const header = `${name}: ${description}`;
  const { countTokens: count } = await embedding();
  const budget = MODEL_MAX_TOKENS - SPECIAL_TOKENS - count(header);
  const pieces = splitByTokens(content, Math.max(budget, 1), count).slice(0, MAX_CHUNKS);
  // content is never empty (the schema refuses it), but a rule with none is still its header
  const texts = (pieces.length === 0 ? [''] : pieces).map((piece) =>
    piece === '' ? header : `${header} ${piece}`,
  );
  const vectors: Array<Float32Array> = [];
  for (const text of texts) vectors.push(await exclusive(async () => embedText(text)));
  return vectors;
};

export const transformersEmbedder: Embedder = {
  recipe: EMBEDDING_RECIPE,
  embedQuery: async (message) => exclusive(async () => embedText(`${QUERY_PREFIX}${message}`)),
  embedRule,
};
