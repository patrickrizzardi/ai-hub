/**
 * The `default` of a switch that names every case of a union: the compiler rejects it the moment
 * a case is missing, and a value that gets here anyway (a frame the types did not predict) throws
 * instead of falling through silently.
 */
export const assertNever = (value: never): never => {
  throw new TypeError(`Unhandled case ${JSON.stringify(value)}`);
};
