import { describe, expect, test } from 'bun:test';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { liftImages, MAX_IMAGE_BYTES, MAX_IMAGES_PER_RESULT } from './imageBlocks';

/*
 * High tier (untrusted input: a remote server's result is rewritten before the model sees it).
 * Bugs caught: a picture left as megabytes of base64 text the model cannot see; and the opposite, a
 * result of another server that is not an image changed, so a tool's real data is lost or its
 * JSON altered.
 */

const bytesOf = (size: number, fill = 7): string => Buffer.alloc(size, fill).toString('base64');
const PNG = bytesOf(300, 1);
const JPEG = bytesOf(300, 2);

const textResult = (text: string): CallToolResult => ({ content: [{ type: 'text', text }] });
const jsonResult = (value: unknown): CallToolResult => textResult(JSON.stringify(value));
const texts = (result: CallToolResult): Array<string> =>
  result.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
const images = (result: CallToolResult) =>
  result.content.flatMap((block) => (block.type === 'image' ? [block] : []));

describe('liftImages', () => {
  test('lifts an image field out of JSON text, leaving every other byte of the text', () => {
    const text = `{"returnValue": {"image": {"mimeType":"image/png","data":"${PNG}"}, "size": 1.0, "id": 12345678901234567890}}`;
    const lifted = liftImages(textResult(text));
    expect(images(lifted)).toEqual([{ type: 'image', data: PNG, mimeType: 'image/png' }]);
    expect(texts(lifted)).toEqual([
      text.replace(PNG, '[image 1: image/png, 0.0 MB, sent as an image block]'),
    ]);
    // the text is still the JSON it was, with the placeholder as the data
    expect(JSON.parse(texts(lifted)[0] ?? '')).toMatchObject({
      returnValue: { image: { mimeType: 'image/png' }, size: 1 },
    });
    expect(texts(lifted)[0]).not.toContain(PNG);
  });

  test('lifts the image form with type, several images, and the same image once', () => {
    const lifted = liftImages(
      jsonResult({
        a: { type: 'image', mimeType: 'image/jpeg', data: JPEG },
        list: [
          { mimeType: 'image/png', data: PNG },
          { mimeType: 'image/png', data: PNG },
        ],
      }),
    );
    expect(images(lifted).map(({ mimeType }) => mimeType)).toEqual(['image/jpeg', 'image/png']);
    expect(texts(lifted)[0]).toContain('[image 1: image/jpeg');
    expect(texts(lifted)[0]).toContain('[image 2: image/png');
  });

  test('lifts at most the cap, leaving the rest in the text', () => {
    const many = Array.from({ length: MAX_IMAGES_PER_RESULT + 1 }, (_, index) => ({
      mimeType: 'image/png',
      data: bytesOf(300, index + 10),
    }));
    const lifted = liftImages(jsonResult(many));
    expect(images(lifted)).toHaveLength(MAX_IMAGES_PER_RESULT);
    expect(texts(lifted)[0]).toContain(many[MAX_IMAGES_PER_RESULT]?.data ?? 'missing');
  });

  test('holds the cap across the text blocks of one result', () => {
    const block = (seed: number): CallToolResult['content'][number] => ({
      type: 'text',
      text: JSON.stringify(
        [1, 2, 3].map((index) => ({
          mimeType: 'image/png',
          data: bytesOf(300, seed * 10 + index),
        })),
      ),
    });
    const lifted = liftImages({ content: [block(1), block(2), block(3)] });
    expect(images(lifted)).toHaveLength(MAX_IMAGES_PER_RESULT);
  });

  const leftAlone: Array<[string, CallToolResult]> = [
    ['an extra key', jsonResult({ image: { mimeType: 'image/png', data: PNG, name: 'x' } })],
    ['a type that is not image', jsonResult({ type: 'blob', mimeType: 'image/png', data: PNG })],
    ['another mime type', jsonResult({ mimeType: 'text/plain', data: PNG })],
    ['svg, which can carry script', jsonResult({ mimeType: 'image/svg+xml', data: PNG })],
    ['data that is not base64', jsonResult({ mimeType: 'image/png', data: `${PNG.slice(4)}!!!!` })],
    ['base64 of the wrong length', jsonResult({ mimeType: 'image/png', data: PNG.slice(0, -1) })],
    ['data too short to be a picture', jsonResult({ mimeType: 'image/png', data: 'AAAA' })],
    ['data that is not a string', jsonResult({ mimeType: 'image/png', data: [1, 2, 3] })],
    [
      'a picture over the size cap',
      jsonResult({ mimeType: 'image/png', data: bytesOf(MAX_IMAGE_BYTES + 3) }),
    ],
    ['text that is not JSON', textResult(`mimeType image/png data ${PNG}`)],
    ['JSON that is not an object or array', textResult(`"mimeType ${PNG}"`)],
    [
      'JSON nested past the depth limit',
      jsonResult({
        a: {
          b: { c: { d: { e: { f: { g: { h: { i: { mimeType: 'image/png', data: PNG } } } } } } } },
        },
      }),
    ],
    [
      'an error result',
      {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ mimeType: 'image/png', data: PNG }) }],
      },
    ],
    [
      'an image the server already sent as an image block, and its structuredContent',
      {
        content: [
          { type: 'image', data: PNG, mimeType: 'image/png' },
          { type: 'text', text: 'done' },
        ],
        structuredContent: { image: { mimeType: 'image/png', data: PNG } },
      },
    ],
  ];
  test.each(leftAlone)('leaves %s exactly as it came', (_name, result) => {
    expect(liftImages(result)).toBe(result);
  });

  // bug caught: base64 the text writes with escaped slashes cannot be cut out of the original
  // text, and is then left in it rather than the text being re-serialized
  test('leaves an image whose text spells the data with escapes', () => {
    const slashy = Buffer.from(Array.from({ length: 300 }, () => 0xff)).toString('base64');
    expect(slashy).toContain('/');
    const result = textResult(
      `{"mimeType":"image/png","data":"${slashy.replaceAll('/', String.raw`\/`)}"}`,
    );
    expect(liftImages(result)).toBe(result);
  });
});
