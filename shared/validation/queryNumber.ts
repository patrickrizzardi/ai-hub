import * as v from 'valibot';

// A whole number in a query string, within min and max: the paging parameters of the read routes.
export const queryNumber = (
  name: string,
  min: number,
  max: number,
): v.GenericSchema<string, number> =>
  v.pipe(
    v.string(),
    v.regex(/^\d+$/, `${name} must be a whole number`),
    v.transform(Number),
    v.safeInteger(`${name} must be a whole number`),
    v.minValue(min, `${name} must be at least ${min}`),
    v.maxValue(max, `${name} must be at most ${max}`),
  );
