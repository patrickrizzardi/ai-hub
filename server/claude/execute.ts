import { startup } from '@anthropic-ai/claude-agent-sdk';

type Chunk = { kind: 'thinking' | 'answer'; text: string };

// emit is where a websocket send goes for live chunks; the grouped result is returned at the end
export const execute = async (
  options: { sessionName?: string },
  emit: (chunk: Chunk) => void = () => {},
) => {
  // Allows starting up a session and keeping it open so we dont pay the price of a cold boot
  const warmup = await startup({
    options: {
      maxTurns: 3,
      allowedTools: [],
      allowDangerouslySkipPermissions: true,
      model: 'sonnet',
      effort: 'low',
      plugins: [],
      mcpServers: {},
      cwd: '',
      hooks: {},
      resume: '',
      skills: [],
      includePartialMessages: true,
      // summarized makes thinking deltas actually carry text
      thinking: { type: 'adaptive', display: 'summarized' },
    },
  });
  const response = warmup.query('What is the easiest way to analyze for sql injection');
  let thinking = '';
  let answer = '';
  for await (const m of response) {
    // only raw API stream events carry live deltas
    if (m.type !== 'stream_event') continue;
    const e = m.event;
    if (e.type !== 'content_block_delta') continue;
    // the delta type is the separator: thinking_delta vs text_delta
    if (e.delta.type === 'thinking_delta') {
      thinking += e.delta.thinking;
      emit({ kind: 'thinking', text: e.delta.thinking });
    } else if (e.delta.type === 'text_delta') {
      answer += e.delta.text;
      emit({ kind: 'answer', text: e.delta.text });
    }
  }
  return { thinking, answer };
};
