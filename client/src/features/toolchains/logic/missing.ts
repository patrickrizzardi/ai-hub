import type { MissingToolchain } from '@shared/validation/Toolchains';

/** "Rust", "Rust and Python", "Rust, Python and Go". */
const joinWords = (words: ReadonlyArray<string>): string =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/**
 * The words of the strip's tail, by how many toolchains are missing: "the Rust toolchain isn't
 * attached" for one, "neither toolchain is attached" for two, "none of these toolchains are
 * attached" for more.
 */
export const attachedWords = (missing: ReadonlyArray<MissingToolchain>): string => {
  const [only] = missing;
  if (missing.length === 1 && only !== undefined) {
    return `the ${only.label} toolchain isn't attached, so agents can't build or test it`;
  }
  return missing.length === 2
    ? "neither toolchain is attached, so agents can't build or test them"
    : "none of these toolchains are attached, so agents can't build or test them";
};

/** The toolchains named in the strip: "Rust and Python". */
export const missingNames = (missing: ReadonlyArray<MissingToolchain>): string =>
  joinWords(missing.map((one) => one.label));

/** The files that asked for them, in the same order: "Cargo.toml, pyproject.toml". */
export const missingFiles = (missing: ReadonlyArray<MissingToolchain>): string =>
  missing.map((one) => one.file).join(', ');
