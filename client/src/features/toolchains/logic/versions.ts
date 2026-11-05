import { MAX_TOOLCHAIN_VERSIONS, TOOLCHAIN_VERSION } from '@shared/validation/Toolchains';

/**
 * Why a typed version cannot be added, in the dialog's words, or null when the hub may be asked.
 * Only what the browser can know is judged here: the form the hub accepts for any toolchain, a
 * repeat, and a full list. Whether the vendor has the release, and the toolchain's own narrower
 * form, are the hub's to say.
 */
export const versionProblem = (
  typed: string,
  list: ReadonlyArray<string>,
  name: string,
  example: string | undefined,
): string | null => {
  const version = typed.trim();
  if (version === '') {
    return 'Type a version number.';
  }
  if (!TOOLCHAIN_VERSION.test(version)) {
    return `That isn’t a ${name} version number. Use just the number${example === undefined ? '' : `, such as ${example}`}.`;
  }
  if (list.includes(version)) {
    return `${version} is already on the list.`;
  }
  if (list.length >= MAX_TOOLCHAIN_VERSIONS) {
    return `${name} allows at most ${MAX_TOOLCHAIN_VERSIONS} versions. Remove one first.`;
  }
  return null;
};
