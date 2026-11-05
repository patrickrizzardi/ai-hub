import { MAX_ALLOWED_VERSIONS, SERVICE_VERSION } from '@shared/validation/Services';

/*
 * A service's allowed versions. The hub gives a new attachment the first version on the list
 * (server/modules/services/attachmentPlan.ts), so the list is kept newest first: a version added
 * here goes where its number puts it, and the first is the one the page marks Default.
 */

/**
 * A tag's release numbers, for ordering: `17` is [17], `16.4` is [16, 4], `17-bookworm` is [17],
 * `1.38.0` is [1, 38, 0]. A tag that starts with no number (`latest`) has none.
 */
const numbersOf = (tag: string): ReadonlyArray<number> => {
  const match = /^v?(\d+(?:\.\d+)*)/.exec(tag);
  return match?.[1] === undefined ? [] : match[1].split('.').map(Number);
};

/**
 * Whether `a` is a newer line than `b`. A shorter tag that agrees on every number it has is the
 * newer one, since `17` follows the newest 17.x; a tag with no number sorts after every numbered one.
 */
const compareNewestFirst = (a: string, b: string): number => {
  const left = numbersOf(a);
  const right = numbersOf(b);
  if (left.length === 0 || right.length === 0) {
    return Number(left.length === 0) - Number(right.length === 0);
  }
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = (right[index] ?? 0) - (left[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
};

/**
 * The list with `tag` added where it belongs, newest first. A version the list already holds keeps
 * its place among equals, so adding one never reorders the owner's existing versions.
 */
export const withVersion = (list: ReadonlyArray<string>, tag: string): Array<string> => {
  const index = list.findIndex((held) => compareNewestFirst(tag, held) < 0);
  return index === -1 ? [...list, tag] : [...list.slice(0, index), tag, ...list.slice(index)];
};

/**
 * Why a typed tag cannot be added, in the dialog's words, or null when the hub may be asked. Only
 * the official repository's tags are accepted, so anything naming an image, a registry or a digest
 * is refused before it is sent.
 */
export const tagProblem = (
  typed: string,
  list: ReadonlyArray<string>,
  repository: string,
  example: string,
): string | null => {
  const tag = typed.trim();
  if (tag === '') {
    return 'Type a tag.';
  }
  if (/[/:@]/.test(tag)) {
    return `That names another image. Only tags of the official ${repository} image are accepted, so type just the tag, such as ${example}.`;
  }
  if (!SERVICE_VERSION.test(tag)) {
    return 'A tag is letters, digits, ".", "_" and "-", at most 64, starting with a letter or digit.';
  }
  if (list.includes(tag)) {
    return `${tag} is already on the list.`;
  }
  if (list.length >= MAX_ALLOWED_VERSIONS) {
    return `At most ${MAX_ALLOWED_VERSIONS} versions; remove one first.`;
  }
  return null;
};
