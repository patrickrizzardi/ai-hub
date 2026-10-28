import * as v from 'valibot';

const IdSchema = v.pipe(
  v.string(),
  v.regex(/^[1-9]\d*$/, 'Must be a positive whole number'),
  v.transform(Number),
  v.safeInteger('Must be a positive whole number'),
);

// The `:id` of a route as a number. A malformed or missing id throws ValiError, which answers 400.
export const idParam = (ctx: {
  request: { params?: Record<string, string | undefined> | undefined };
}): number => v.parse(IdSchema, ctx.request.params?.['id']);
