import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/*
 * Turns an image a tool put in its JSON text into an MCP image block the agent can see. Unreal's
 * CaptureViewport answers `{"returnValue":{"image":{"mimeType":"image/png","data":"<base64>"}}}` as
 * one text block of a megabyte of base64, which the model cannot view and which costs hundreds of
 * thousands of tokens each time. Here the base64 is cut out of the text (replaced by a one-line
 * placeholder naming the image) and the picture follows as an `image` block.
 *
 * Strict on purpose, so no other server's result changes: only a text block of a successful result,
 * whose text parses as JSON, with an object whose keys are exactly `mimeType` and `data` (or those
 * and `type: "image"`), a mimeType of png, jpeg, gif or webp and `data` that is valid base64 of a
 * plausible size. Anything else (extra keys, other types, damaged or oversize base64, non-JSON text,
 * an image the text spells with escapes the parse undid) is left exactly as the server sent it.
 * The text is edited by cutting the one string out of the original, never re-serialized, so every
 * other byte of it, numbers and spacing included, stays. structuredContent and the server's own
 * image blocks are not touched.
 *
 * O(text) time and memory per text block; a block over MAX_TEXT_CHARS is not looked at.
 */

export const MAX_TEXT_CHARS = 16 * 1024 * 1024;
export const MAX_IMAGES_PER_RESULT = 4;
// the largest picture a model takes, decoded
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MIN_BASE64_CHARS = 64;
const MAX_DEPTH = 8;
const MAX_NODES = 50_000;
const IMAGE_MIME_TYPES: ReadonlyArray<string> = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
];
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

interface FoundImage {
  mimeType: string;
  data: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const decodedBytes = (base64: string): number => {
  const padding = base64.length - base64.replace(/=+$/, '').length;
  return (base64.length / 4) * 3 - padding;
};

// The image the object is, or null.
const imageOf = (node: Record<string, unknown>): FoundImage | null => {
  const keys = Object.keys(node);
  const hasType = keys.includes('type');
  if (keys.length !== (hasType ? 3 : 2) || !keys.includes('mimeType') || !keys.includes('data')) {
    return null;
  }
  if (hasType && node['type'] !== 'image') return null;
  const { mimeType, data } = node;
  if (typeof mimeType !== 'string' || !IMAGE_MIME_TYPES.includes(mimeType)) return null;
  if (typeof data !== 'string' || data.length < MIN_BASE64_CHARS) return null;
  if (data.length % 4 !== 0 || !BASE64.test(data) || decodedBytes(data) > MAX_IMAGE_BYTES) {
    return null;
  }
  return { mimeType, data };
};

// The first `limit` images in the parsed text, first seen first, one per distinct data; stops at the
// caps.
const findImages = (root: unknown, limit: number): Array<FoundImage> => {
  const found = new Map<string, FoundImage>();
  const pending: Array<{ node: unknown; depth: number }> = [{ node: root, depth: 0 }];
  let visited = 0;
  for (
    let next = pending.pop();
    next !== undefined && visited < MAX_NODES && found.size < limit;
    next = pending.pop()
  ) {
    visited += 1;
    const { node, depth } = next;
    if (depth > MAX_DEPTH) continue;
    if (Array.isArray(node)) {
      for (const item of node.toReversed()) pending.push({ node: item, depth: depth + 1 });
    } else if (isRecord(node)) {
      const image = imageOf(node);
      if (image !== null) {
        if (!found.has(image.data)) found.set(image.data, image);
        continue;
      }
      for (const value of Object.values(node).toReversed()) {
        pending.push({ node: value, depth: depth + 1 });
      }
    }
  }
  return [...found.values()];
};

// The JSON the text holds, or undefined when it is not JSON.
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const megabytes = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

// The text with the base64 of up to `limit` images replaced, and those images as blocks.
const convertText = (
  text: string,
  firstNumber: number,
  limit: number,
): { text: string; images: Array<{ type: 'image'; data: string; mimeType: string }> } => {
  const unchanged = { text, images: [] };
  if (text.length > MAX_TEXT_CHARS || !text.includes('mimeType')) return unchanged;
  const [opening] = text.trimStart();
  if (opening !== '{' && opening !== '[') return unchanged;
  const parsed = parseJson(text);
  if (parsed === undefined) return unchanged;
  let edited = text;
  const images: Array<{ type: 'image'; data: string; mimeType: string }> = [];
  for (const image of findImages(parsed, limit)) {
    // an image whose base64 the text spells differently (escapes) is left in the text as it is
    if (!edited.includes(image.data)) continue;
    const number = firstNumber + images.length;
    edited = edited.replaceAll(
      image.data,
      `[image ${number}: ${image.mimeType}, ${megabytes(decodedBytes(image.data))}, sent as an image block]`,
    );
    images.push({ type: 'image', data: image.data, mimeType: image.mimeType });
  }
  return { text: edited, images };
};

// The result with images lifted out of its text blocks; the same object when there is none.
export const liftImages = (result: CallToolResult): CallToolResult => {
  if (result.isError === true || !Array.isArray(result.content)) return result;
  const content: CallToolResult['content'] = [];
  let lifted = 0;
  for (const block of result.content) {
    if (block.type !== 'text' || lifted >= MAX_IMAGES_PER_RESULT) {
      content.push(block);
      continue;
    }
    const converted = convertText(block.text, lifted + 1, MAX_IMAGES_PER_RESULT - lifted);
    if (converted.images.length === 0) {
      content.push(block);
      continue;
    }
    lifted += converted.images.length;
    content.push({ ...block, text: converted.text }, ...converted.images);
  }
  return lifted === 0 ? result : { ...result, content };
};
