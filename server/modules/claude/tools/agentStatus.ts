import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { durationText, failure, questionText, toolText } from './contract';
import type { HubOps, StatusEntry } from './contract';

/*
 * agent_status: how sessions the caller dispatched are doing, read without waiting and without
 * consuming any report. With no ids it lists the sessions the caller dispatched itself. The
 * questions agents it dispatched have asked it and it has not answered come first.
 */

export const AGENT_STATUS_DESCRIPTION =
  'See how agents you dispatched are doing, without waiting: for each session, whether it is running or idle and whether you paused it, how long its current work has run, its context size when known, and when it last did something. With no sessionIds it lists the agents you dispatched yourself. Questions they asked you and you have not answered are listed first.';

const inputSchema = {
  sessionIds: z
    .array(z.string())
    .max(50)
    .optional()
    .describe('The sessions to look at; leave out for all the agents you dispatched'),
};

const pauseText: Record<StatusEntry['pause'], string> = {
  none: '',
  pausing: ', pausing: it holds after this run until you resume it with resume_agent',
  paused: ', paused: it takes no new message until you resume it with resume_agent',
};

const entryText = (entry: StatusEntry, now: number): string => {
  const ran = entry.runMs === null ? '' : ` for ${durationText(entry.runMs)}`;
  const plain = entry.running ? `running${ran}` : 'idle';
  const brief = entry.running ? 'writing its back brief' : 'its back brief awaits your approval';
  const state = `${entry.backBrief ? `${plain}, ${brief}` : plain}${pauseText[entry.pause]}`;
  const context =
    entry.contextTokens === null || entry.contextWindow === null
      ? 'context size not known yet'
      : `context ${entry.contextTokens.toLocaleString('en-US')} of ${entry.contextWindow.toLocaleString('en-US')} tokens`;
  const title = entry.title === null ? '' : ` "${entry.title}"`;
  return `Session ${entry.sessionId}${title}: ${state}, ${context}, last active ${durationText(now - entry.lastActivity.getTime())} ago.`;
};

export const agentStatusTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'agent_status',
    AGENT_STATUS_DESCRIPTION,
    inputSchema,
    async ({ sessionIds }) => {
      try {
        const [entries, questions] = await Promise.all([ops.status(sessionIds), ops.questions()]);
        const now = Date.now();
        const asked = questions.map(questionText);
        const statuses =
          entries.length === 0 && asked.length === 0
            ? ['You have not dispatched any agents.']
            : [entries.map((entry) => entryText(entry, now)).join('\n')];
        return toolText([...asked, ...statuses].filter((part) => part !== '').join('\n\n'));
      } catch (error) {
        return failure('Status refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
