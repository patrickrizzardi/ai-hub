import * as v from 'valibot';

const IdSchema = v.pipe(
  v.string(),
  v.regex(/^[1-9]\d*$/, 'Must be a positive whole number'),
  v.transform(Number),
  v.safeInteger('Must be a positive whole number'),
);

// The `:id` of a route (or the parameter `name` names) as a number. A malformed or missing id
// throws ValiError, which answers 400.
export const idParam = (
  ctx: {
    request: { params?: Record<string, string | undefined> | undefined };
  },
  name = 'id',
): number => v.parse(IdSchema, ctx.request.params?.[name]);

export const stringParam = (
  ctx: {
    request: { params?: Record<string, string | undefined> | undefined };
  },
  name = 'id',
): string => ctx.request.params?.[name] ?? '';
