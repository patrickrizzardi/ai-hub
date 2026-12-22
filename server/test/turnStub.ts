import type { SDKUserMessage, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { createTurnInput, promptOf, textOf as messageText } from '../modules/claude/turnInput';
import type { Message, TurnPrompt } from '../modules/claude/turnInput';
import { pushStamper } from '../modules/images/send';
import type { Harness } from './harness';
import { withDispatchCard } from './dispatchCard';

type TurnResult = Awaited<ReturnType<typeof startTurn>['done']>;

/*
 * A stand-in for the agent runner, shared by the tests that follow what a session's agent is
 * given through the real hub (forward-image.test.ts, dispatch-attachments.test.ts): it takes the
 * hub's own turn input (claude/turnInput.ts, with the image and file linking execute.ts pushes
 * through) and stores each message it reads in the session's transcript store, as the CLI does, so
 * a reload (the chat API) shows it. A turn whose newest text starts with `GATE <name>` stays open
 * until release(name). No real agent runs.
 */

export interface Run {
  sessionId: string;
  prompt: string;
  options: RunOptions;
  // every message the turn input handed the CLI stand-in, the opening one first
  taken: Array<SDKUserMessage>;
  stored: Array<SDKUserMessage>;
  finished: boolean;
}

export const runs: Array<Run> = [];

// A turn whose newest text starts with `GATE <name>` stays open until release(name).
const gates = new Map<string, () => void>();
export const release = (name: string): void => {
  gates.get(name)?.();
};

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : messageText(prompt.at(-1) ?? '');

export const stubRunner: typeof startTurn = (prompt, session, options, { emit, openingId }) => {
  const text = newestText(prompt);
  const run: Run = {
    sessionId: session.id,
    prompt: text,
    options,
    taken: [],
    stored: [],
    finished: false,
  };
  runs.push(run);
  const input = createTurnInput();
  const stamped = pushStamper(session.id, {
    image: (image) => {
      emit({ type: 'imageAdded', image, sessionId: session.id });
    },
    file: (file) => {
      emit({ type: 'fileAdded', file, sessionId: session.id });
    },
  });
  const stored = (async (): Promise<void> => {
    const { sessionStore } = await import('../modules/claude/sessionStore');
    for await (const message of input.iterable) {
      run.taken.push(message);
      const entry = {
        type: 'user',
        uuid: message.uuid,
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: message.message.content },
      } as unknown as SessionStoreEntry;
      await sessionStore.append({ projectKey: 'p', sessionId: session.id }, [entry]);
      run.stored.push(message);
    }
  })();
  const first = stamped(input.push(prompt, undefined, openingId), prompt);
  emit({ type: 'messageDelivered', id: first, sessionId: session.id });
  const ended = Promise.withResolvers<boolean>();
  const gate = /^GATE (\S+)/.exec(text)?.[1];
  if (gate === undefined) ended.resolve(false);
  else gates.set(gate, () => ended.resolve(false));
  const done = (async (): Promise<TurnResult> => {
    await Bun.sleep(5);
    const cancelled = await ended.promise;
    input.close();
    await stored;
    run.finished = true;
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  return {
    send: (message: Message, given) => {
      if (run.finished) return null;
      const pushed = promptOf(message);
      const id = stamped(input.push(pushed, 'next', given), pushed);
      // reported once the caller has noted its words under this id, as the CLI reports it after
      // reading the message, not inside send() (sessions/noting.ts takes the words by this id)
      Bun.sleep(5)
        .then(() => {
          emit({ type: 'messageDelivered', id, sessionId: session.id });
        })
        .catch(() => undefined);
      return id;
    },
    cancel: () => {
      ended.resolve(true);
    },
    done,
  };
};

// Ends every open turn and waits for the wake-ups their ends cause, so a test leaves no run behind
// to reach the database after the harness closed it.
export const settleRuns = async (): Promise<void> => {
  for (let known = -1; known !== runs.length;) {
    known = runs.length;
    for (const open of gates.values()) open();
    await until(() => (runs.every((run) => run.finished) ? true : undefined));
    await Bun.sleep(20);
  }
};

// Polls the stub's own state, never a timer standing in for it.
export const until = async <T>(find: () => T | undefined): Promise<T> => {
  for (;;) {
    const found = find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

export const toolsOf =
  (run: Run) =>
  async (tool: string, input: Record<string, unknown>): Promise<ToolText> => {
    const definition = (run.options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    return (await definition.handler(await withDispatchCard(tool, input), {
      signal: new AbortController().signal,
    })) as ToolText;
  };

export const textOf = (result: ToolText): string =>
  result.content.map((part) => part.text).join('\n');

export const dispatched = (result: ToolText): string => {
  const match = /^sessionId: (\S+)$/.exec(textOf(result));
  if (match?.[1] === undefined) throw new Error(`not dispatched: ${textOf(result)}`);
  return match[1];
};

export interface Chain {
  user: number;
  root: Run;
  lead: Run;
  asker: Run;
  project: number;
  // Lead's and Asker's agents, an Outsider no delegate line reaches from Root or Lead, and with
  // `consultant` a Consultant Root has a consult line to, attached to no project
  agents: { lead: number; asker: number; outsider: number; consultant: number | undefined };
}

// A user with Root (started by the owner), Lead and Asker, each dispatching the next. `tag` makes
// the gate names of a test its own: a run is found by its text.
export const chainOf = async (
  h: Harness,
  tag: string,
  { consultant = false }: { consultant?: boolean } = {},
): Promise<Chain> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  const dispatcherTools = ['Read', 'mcp__hub__dispatch_agent', 'mcp__hub__wait_for_agents'];
  const [rootAgent, leadAgent, askerAgent, outsiderAgent] = await Promise.all([
    h.newAgent(user, {
      name: 'Root',
      tools: consultant ? [...dispatcherTools, 'mcp__hub__consult_agent'] : dispatcherTools,
      projectIds: [project],
    }),
    h.newAgent(user, { name: 'Lead', tools: dispatcherTools, projectIds: [project] }),
    h.newAgent(user, { name: 'Asker', tools: ['Read'], projectIds: [project] }),
    h.newAgent(user, { name: 'Outsider', tools: ['Read'], projectIds: [project] }),
  ]);
  const seats = await Promise.all(
    [rootAgent, leadAgent, askerAgent].map(async (a) => h.newSeat(user, a)),
  );
  await h.newLine(user, seats[1] ?? 0, seats[2] ?? 0, 'delegate');
  await h.newLine(user, seats[0] ?? 0, seats[1] ?? 0, 'delegate');
  const consultantAgent = consultant
    ? await h.newAgent(user, { name: 'Consultant', tools: ['Read'] })
    : undefined;
  if (consultantAgent !== undefined) {
    await h.newLine(user, seats[0] ?? 0, await h.newSeat(user, consultantAgent), 'consult');
  }
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  await dispatch({
    userId: user,
    agentId: rootAgent,
    projectId: project,
    text: `GATE ${tag}-r`,
    attach: hubAttachOf,
  });
  const root = await until(() => runs.find((run) => run.prompt === `GATE ${tag}-r`));
  const leadId = dispatched(
    await toolsOf(root)('dispatch_agent', {
      agentId: leadAgent,
      projectId: project,
      text: `GATE ${tag}-l`,
    }),
  );
  const lead = await until(() => runs.find((run) => run.sessionId === leadId));
  const askerId = dispatched(
    await toolsOf(lead)('dispatch_agent', {
      agentId: askerAgent,
      projectId: project,
      text: `GATE ${tag}-a`,
    }),
  );
  const asker = await until(() => runs.find((run) => run.sessionId === askerId));
  return {
    user,
    root,
    lead,
    asker,
    project,
    agents: {
      lead: leadAgent,
      asker: askerAgent,
      outsider: outsiderAgent,
      consultant: consultantAgent,
    },
  };
};
