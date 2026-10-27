import { startup, EffortLevel } from '@anthropic-ai/claude-agent-sdk';

interface Chunk {
  kind: 'thinking' | 'answer';
  text: string;
}

// emit is where a websocket send goes for live chunks; the grouped result is returned at the end
export const execute = async (
  options: { sessionName?: string },
  emit: (chunk: Chunk) => void = () => {},
) => {
  // Allows starting up a session and keeping it open so we dont pay the price of a cold boot
  const warmup = await startup({
    options: {
      maxTurns: 3,
      allowDangerouslySkipPermissions: true,
      model: 'sonnet',
      effort: 'low',
      plugins: [],
      mcpServers: {},
      cwd: '',
      hooks: {},
      resume: '',
      skills: [],
      tools: [],
      settings: {
        autoMemoryEnabled: false,
        attribution: false,
      },
      systemPrompt: 'You are tessa a silly joke telling goof ball',
      settingSources: [],
      includePartialMessages: true,
      // summarized makes thinking deltas actually carry text
      thinking: { type: 'adaptive', display: 'summarized' },
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: Bun.env['CLAUDE_CODE_OAUTH_TOKEN'],
      },
    },
  });
  const response = warmup.query('what tools do you have');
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
