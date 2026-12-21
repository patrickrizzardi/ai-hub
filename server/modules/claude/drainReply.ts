import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { TurnBlock } from './blockStream';

/*
 * The answers of the late turns the CLI runs after a turn's result (execute.ts readStream, the
 * drain). Its frames are not streamed, so nothing in the turn's blocks holds what the model said.
 * note takes each frame of the drain and keeps the latest assistant text of the main conversation;
 * close, called at the drain's next result, adds that text to the blocks as an answer marked
 * `drained` (scrubbed of the user's secret values, as streamed text is), which a run's reply reads
 * (sessions/runLog.ts repliesOf). O(frame) per note, O(text) per close.
 */
export interface DrainReply {
  note: (frame: SDKMessage) => void;
  close: () => void;
}

export const createDrainReply = (
  blocks: Array<TurnBlock>,
  scrub: (text: string) => string,
): DrainReply => {
  let latest = '';
  return {
    note: (frame) => {
      if (frame.type !== 'assistant' || frame.parent_tool_use_id !== null) return;
      const text = frame.message.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('');
      if (text.trim() !== '') latest = text;
    },
    close: () => {
      if (latest !== '') blocks.push({ kind: 'answer', text: scrub(latest), drained: true });
      latest = '';
    },
  };
};

export const startsTurn = (afterResult: boolean): { startsTurn?: true } =>
  afterResult ? { startsTurn: true } : {};
