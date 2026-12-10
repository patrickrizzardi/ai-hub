import { format } from 'prettier';
import type { FormatReply, FormatRequest } from './offThreadFormat';

/*
 * The worker offThreadFormat.ts runs Prettier in: one request at a time, each answered with the
 * formatted text or why Prettier refused it. Runs nothing else. It says it is ready once Prettier
 * and the parsers a rule file needs (markdown, its YAML frontmatter, and the languages a fenced code block is formatted in) are loaded, so a call's time
 * limit never counts the load.
 */

declare const self: Worker;

const WARM_UP_TEXT = [
  '---\nname: warm\n---\n\n* warm\n',
  '```ts\nconst warm: number = 1\n```',
  '```js\nconst warm = 1\n```',
  '```json\n{"warm": 1}\n```',
  '```css\nwarm { color: red }\n```',
  '```yaml\nwarm: 1\n```',
].join('\n\n');

self.onmessage = async (event: MessageEvent<FormatRequest>): Promise<void> => {
  const { text, options } = event.data;
  const reply: FormatReply = await format(text, options).then(
    (formatted): FormatReply => ({ ok: true, text: formatted }),
    (error: unknown): FormatReply => ({
      ok: false,
      why: error instanceof Error ? error.message : 'unreadable',
    }),
  );
  self.postMessage(reply);
};

await format(WARM_UP_TEXT, { filepath: 'warm-up.md' }).catch(() => undefined);
self.postMessage({ ready: true });
