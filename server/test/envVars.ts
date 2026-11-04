/*
 * Process environment variables a test file sets for itself (the services socket and host its
 * fake daemon answers on): set here, and put back as they were by what this returns, so a file
 * that runs after it in the same process never inherits them.
 */
export const setEnv = (values: Readonly<Record<string, string>>): (() => void) => {
  const before = Object.keys(values).map((name) => [name, Bun.env[name]] as const);
  Object.assign(Bun.env, values);
  return () => {
    for (const [name, value] of before) {
      if (value === undefined) Reflect.deleteProperty(Bun.env, name);
      else Bun.env[name] = value;
    }
  };
};
