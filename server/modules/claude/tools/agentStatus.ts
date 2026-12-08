import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { escapePromptText } from '../../notes/promptText';
import { durationText, questionText } from './agentReportText';
import { failure, toolText } from './contract';
import type { HubOps, StatusEntry } from './contract';

/*
 * agent_status: how sessions the caller dispatched are doing, read without waiting and without
 * consuming any report. With no ids it lists the sessions the caller dispatched itself. The
 * questions agents it dispatched have asked it and it has not answered come first.
 */

export const AGENT_STATUS_DESCRIPTION =
  'Look at agents you dispatched or consulted, without waiting or taking their results (read-only). For each session: running (and for how long) or idle, whether its back brief waits on your approval, whether a result owed to you could not be sent (your next wait_for_agents gives it), whether it is paused, its context size when known, and its last activity. With no sessionIds it lists every agent you dispatched or consulted whose org line still stands.';

const inputSchema = {
  sessionIds: z
    .array(z.string())
    .max(50)
    .optional()
    .describe(
      'From dispatch_agent or consult_agent, or from further down your tree; leave out for every agent you dispatched or consulted; an empty list shows none',
    ),
};

const pauseText: Record<StatusEntry['pause'], string> = {
  none: '',
  pausing: ', pausing: it holds once its running tool call ends, until it is resumed',
  paused: ', paused: it takes no new message until it is resumed',
};

const entryText = (entry: StatusEntry, now: number): string => {
  const ran = entry.runMs === null ? '' : ` for ${durationText(entry.runMs)}`;
  const plain = entry.running ? `running${ran}` : 'idle';
  const brief = entry.running ? 'writing its back brief' : 'its back brief awaits your approval';
  const owed = entry.resultOwed
    ? ', its last result could not be sent to you: wait_for_agents on it gives it'
    : '';
  const state = `${entry.backBrief ? `${plain}, ${brief}` : plain}${owed}${pauseText[entry.pause]}`;
  const context =
    entry.contextTokens === null || entry.contextWindow === null
      ? 'context size not known yet'
      : `context ${entry.contextTokens.toLocaleString('en-US')} of ${entry.contextWindow.toLocaleString('en-US')} tokens`;
  const title = entry.title === null ? '' : ` "${escapePromptText(entry.title)}"`;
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
