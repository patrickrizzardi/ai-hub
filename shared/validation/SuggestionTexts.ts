import * as v from 'valibot';

const SUGGESTION_TEXTS_MAX_TARGETS = 200;

export const SuggestionTextsQuerySchema = v.object({
  targets: v.optional(
    v.pipe(
      v.string(),
      v.description(
        'GET /api/v1/sessions/:id/suggestion-texts?targets=<session id>,<session id>,...: the observer session :id, and the sessions it may have sent suggestions to. May be left out or empty. A malformed id or more than 200 ids answers 400 naming the fault.',
      ),
      v.transform((list) => (list === '' ? [] : list.split(','))),
      v.array(v.pipe(v.string(), v.uuid('targets must be a comma separated list of session ids'))),
      v.maxLength(
        SUGGESTION_TEXTS_MAX_TARGETS,
        `targets must hold at most ${SUGGESTION_TEXTS_MAX_TARGETS} session ids`,
      ),
    ),
    '',
  ),
});

const SuggestionTextsSchema = v.pipe(
  v.object({ texts: v.record(v.string(), v.array(v.string())) }),
  v.description(
    'One key per requested target the caller owns (a target that is not theirs, or does not exist, is left out, the same for both); the value is what the observer session sent that session as suggestions, oldest first, as its transcript shows them: the hub introduction line cut off, the rest trimmed, the caller secret values scrubbed. An observer session that is not the caller own answers 404.',
  ),
);

export type SuggestionTexts = v.InferOutput<typeof SuggestionTextsSchema>;
