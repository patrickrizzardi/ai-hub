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
  'See how agents you dispatched or consulted are doing, without waiting or taking their results: for each session, whether it is running or idle, whether its back brief waits on your approval, whether its last result could not be sent to you and waits for your next wait_for_agents, whether you paused it, how long its current work has run, its context size when known, and when it last did something. Read the context size before you send an agent more work: the hub asks an agent to hand its work off to a fresh session (hand_off) once per session, the first time its context grows large, and the report it then gives says so and carries a hub note on its size. With no sessionIds it lists every one you dispatched or consulted whose line from your seat still stands. You may also give the sessionId of an agent below the ones you dispatched, at any depth (the ones they dispatched, and so on) to see how it is doing; a session outside your own dispatch tree answers "No such session". Seeing a session gives you no right to send to, kill, stop or pause it. Questions they asked you and you have not answered are listed first.';

const inputSchema = {
  sessionIds: z
    .array(z.string())
    .max(50)
    .optional()
    .describe(
      'Up to 50 session ids, yours or from further down your dispatch tree; leave out for all you dispatched yourself',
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
