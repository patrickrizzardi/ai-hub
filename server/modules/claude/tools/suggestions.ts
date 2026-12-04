import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  HUB_SUGGESTION_OPEN_CAP,
  hubSuggestionKinds,
} from '../../../../shared/validation/HubSuggestion';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * suggest_hub_change: an agent tells the owner what the hub itself needs (board/hubSuggestions.ts).
 * It writes one suggestion as the caller's agent in the caller's session. Granted by attaching it to
 * the agent (shared/validation/Claude.ts attachedHubTools).
 */

export const SUGGEST_HUB_CHANGE_DESCRIPTION = `Tell the owner about a change the AI Hub's own code needs: a missing hub tool or feature, a bug, or a hub tool whose behaviour or description is wrong, on the server or in the UI. It stores one suggestion as open and changes nothing else: it cannot file a card, edit a tool or delete anything, and you cannot read, edit or withdraw a suggestion afterwards. The owner reads suggestions on the Lessons page's Hub suggestions tab and may make a card from one, archive it with a reason, or leave it; you are not told what they decide, and nothing happens until they read it. Do not use it for how agents are set up or work: an agent's tool grants, access or permissions, agent definitions, roles, org lines, rules, runbooks or notes. Wrong use: "make sure Library Fixer has access to xyz". Those go through record_lesson when the work has a plan, otherwise in your report to the agent that dispatched you, which carries it to the Library Architect. It is also not for the project you work in, and not for a one-off slip of your own run: that belongs on a card (create_task) or in your report. You may hold at most ${HUB_SUGGESTION_OPEN_CAP} open suggestions at a time; the next is refused, with that said, until the owner has archived or filed some. Answers at once with the suggestion's id.`;

const suggestInput = {
  kind: z
    .enum(hubSuggestionKinds)
    .describe(
      "Always a change to the hub's own code, never to how agents are set up (tool access, definitions, roles, rules, runbooks, notes). tool (a hub tool that does not exist and should), toolDescription (a hub tool whose description misled you or left out a limit), feature (a feature the hub's code lacks), fix (a bug: something the hub's code does wrongly), or other (any other change to the hub's code that fits none of these)",
    ),
  title: z
    .string()
    .describe("One line saying what change the hub's code needs; 1 to 120 characters"),
  body: z
    .string()
    .describe(
      "What happened or what is missing in the hub's code, and what you would change in it; plain text, 1 to 4000 characters. Leave out requests to give an agent a tool or access, or to change an agent, role, rule, runbook or note",
    ),
  targetTool: z
    .string()
    .nullish()
    .describe(
      'The hub tool this is about, by its name (record_lesson or mcp__hub__record_lesson); it must be a tool the hub has. Leave it out, or null, when it is about no particular tool, as for a tool that does not exist yet',
    ),
};

export const suggestHubChangeTool = (ops: HubOps): ReturnType<typeof tool<typeof suggestInput>> =>
  tool('suggest_hub_change', SUGGEST_HUB_CHANGE_DESCRIPTION, suggestInput, async (input) => {
    try {
      const suggestion = await ops.suggestionFile(input);
      return toolText(
        `Hub suggestion ${suggestion.id} recorded as open. The owner reads it on the Lessons page's Hub suggestions tab; you will not be told what they decide.`,
      );
    } catch (error) {
      return failure('Suggestion refused', error);
    }
  });
