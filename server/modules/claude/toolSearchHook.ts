import type { HookCallback, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk';
import { PROMPT_TAGS } from '../../../shared/utils/promptTags';
import { TOOL_SEARCH_NAME } from '../../../shared/validation/Claude';
import type { RunOptions } from './execute';
import { wrapPart } from './platformPrompt';
import { toolBlocksFor } from './toolGroups/toolBlocks';

const matchesOf = (toolResponse: unknown): Array<string> => {
  if (typeof toolResponse !== 'object' || toolResponse === null || !('matches' in toolResponse)) {
    return [];
  }
  const { matches } = toolResponse;
  return Array.isArray(matches)
    ? matches.filter((match): match is string => typeof match === 'string')
    : [];
};

const sharedTextFor = (input: HookInput, alreadySent: Set<string>): string | null => {
  if (input.hook_event_name !== 'PostToolUse') return null;
  const blocks = toolBlocksFor(matchesOf(input.tool_response), alreadySent);
  if (blocks.length === 0) return null;
  return blocks.map(({ id, body }) => wrapPart(PROMPT_TAGS[id], body)).join('\n\n');
};

const toolSearchHook = (): HookCallback => {
  const alreadySent = new Set<string>();
  return async (input) => {
    const text = sharedTextFor(input, alreadySent);
    const output: HookJSONOutput =
      text === null
        ? {}
        : { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } };
    return Promise.resolve(output);
  };
};

export const toolSearchHooks = (): NonNullable<RunOptions['hooks']> => ({
  PostToolUse: [{ matcher: TOOL_SEARCH_NAME, hooks: [toolSearchHook()] }],
});
