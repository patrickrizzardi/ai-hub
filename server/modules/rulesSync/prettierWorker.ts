import { format } from 'prettier';
import type { FormatReply, FormatRequest } from './offThreadFormat';

/*
 * The worker offThreadFormat.ts runs Prettier in: one request at a time, each answered with the
 * formatted text or why Prettier refused it. Runs nothing else.
 */

declare const self: Worker;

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
