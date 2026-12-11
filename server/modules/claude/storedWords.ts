import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null;

const hasWords = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

const blockHasWords = (block: unknown): boolean => {
  if (!isFields(block)) return false;
  const { type, text, thinking } = block as { type?: unknown; text?: unknown; thinking?: unknown };
  return (type === 'text' && hasWords(text)) || (type === 'thinking' && hasWords(thinking));
};

export const carriesWords = (entry: SessionStoreEntry): boolean => {
  if (entry.type === 'attachment') {
    const { attachment } = entry as { attachment?: unknown };
    if (!isFields(attachment)) return false;
    const { type, commandMode } = attachment as { type?: unknown; commandMode?: unknown };
    return type === 'queued_command' && commandMode === 'prompt';
  }
  if (entry.type !== 'user' && entry.type !== 'assistant') return false;
  const { message } = entry as { message?: unknown };
  if (!isFields(message)) return false;
  const { content } = message as { content?: unknown };
  if (typeof content === 'string') return entry.type === 'user' && hasWords(content);
  return Array.isArray(content) && content.some(blockHasWords);
};
