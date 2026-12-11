import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { SUGGESTION_MAX } from '../../../../shared/validation/Observer';
import { escapePromptText } from '../../notes/promptText';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

export const SUGGEST_DESCRIPTION =
  'Sends a short suggestion into a session you observe, by the sessionId the feed names it with. It reaches that agent as a message from you, into its running step when it has one, and the agent may follow it or not. Only a session of an agent your seat observes, in the tree you observe, takes one; a session that was handed off passes it on to its successor.';

const inputSchema = {
  sessionId: z.string().min(1).describe('The sessionId the feed names the session with'),
  text: z.string().min(1).max(SUGGESTION_MAX).describe('The suggestion'),
};

export const suggestTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('suggest', SUGGEST_DESCRIPTION, inputSchema, async ({ sessionId, text }) => {
    try {
      const sent = await ops.suggest(sessionId, text);
      return toolText(
        `Suggestion sent to session ${sent.sessionId} (${escapePromptText(sent.agentName)}).`,
      );
    } catch (error) {
      return failure('Suggestion refused', error);
    }
  });
