import { withDispatchCard } from './dispatchCard';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { textOf as messageText } from '../modules/claude/turnInput';
import { sequelize } from '../database/models';
import { textVersion } from '../modules/library/itemText';
import { sameJobAuthors } from '../modules/library/sameJob';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Library change requests that never go stale (library/changePropose.ts, changeFold.ts, changes.ts;
 * the sessions' side in sessions/changeDecisions.ts), through the real app, database, routes and the
 * hub tools an agent calls, with the agent runner replaced by a stub whose turn stays open (so the
 * hub's messages to a session arrive in its running turn). The merge itself is a table of its own
 * (shared/utils/threeWayMerge.test.ts); these tests are what the owner and the agents live: one card
 * per item whoever writes to it, a clash refused to the agent that caused it, an approval that
 * reapplies the card onto what the owner changed, and a card that cannot be reapplied going back to
 * its authors and landing on the same card again. High tier (data integrity: what an approval writes
 * to the Library, and what the owner is asked to decide).
 */

interface Run {
  sessionId: string;
  options: RunOptions;
  // the first message, and what was sent into the running turn
  prompt: string;
  sent: Array<string>;
  cancel: () => void;
}

const runs: Array<Run> = [];

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : messageText(prompt.at(-1) ?? '');

const stubRunner: typeof startTurn = (prompt, session, options, { emit, openingId }) => {
  if (openingId !== undefined)
    emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
  const ended = Promise.withResolvers<boolean>();
  const run: Run = {
    sessionId: session.id,
    options,
    prompt: newestText(prompt),
    sent: [],
    cancel: () => ended.resolve(true),
  };
  runs.push(run);
  const done = (async () => {
    const cancelled = await ended.promise;
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled,
      terminalReason: cancelled ? 'aborted_tools' : null,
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
      terminalReason: cancelled ? 'aborted_tools' : null,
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
    send: (message) => {
      run.sent.push(messageText(message));
      return crypto.randomUUID();
    },
    cancel: () => ended.resolve(true),
    done,
  };
};

let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
  });
});

afterAll(async () => {
  for (const run of runs) run.cancel();
  await h.stop();
});

// Polls the hub's own state, never a timer standing in for it.
const until = async <T>(find: () => T | undefined): Promise<T> => {
  for (;;) {
    const found = find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

const WRITE_TOOLS = [
  'mcp__hub__write_agent',
  'mcp__hub__write_rule',
  'mcp__hub__write_runbook',
  'mcp__hub__write_role',
  'mcp__hub__write_org',
  'mcp__hub__delete_rule',
  'mcp__hub__withdraw_library_change',
  'mcp__hub__read_library_change',
  'mcp__hub__release_library_change',
];

interface Writer {
  agentId: number;
  sessionId: string;
  call: (tool: string, input: Record<string, unknown>) => Promise<ToolText>;
}

interface World {
  user: number;
  project: number;
  alice: Writer;
  bob: Writer;
  carol: Writer;
}

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

// An agent of the user's with a running session, calling the hub tools as its CLI would.
const writerOf = async (user: number, project: number, name: string): Promise<Writer> => {
  const agentId = await h.newAgent(user, {
    name,
    tools: ['Read', ...WRITE_TOOLS],
    projectIds: [project],
  });
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const sessionId = await dispatch({
    userId: user,
    agentId,
    projectId: project,
    text: `Work as ${name}`,
    attach: hubAttachOf,
  });
  const run = await until(() => runs.find((candidate) => candidate.sessionId === sessionId));
  return {
    agentId,
    sessionId,
    call: async (tool, input) => {
      const definition = (run.options.hubTools?.tools ?? []).find(
        (candidate: HubToolDefinition) => candidate.name === tool,
      );
      if (definition === undefined) throw new Error(`the run has no ${tool}`);
      return (await definition.handler(await withDispatchCard(tool, input), {
        signal: new AbortController().signal,
      })) as ToolText;
    },
  };
};

const world = async (): Promise<World> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  return {
    user,
    project,
    alice: await writerOf(user, project, 'Alice'),
    bob: await writerOf(user, project, 'Bob'),
    carol: await writerOf(user, project, 'Carol'),
  };
};

// What a session was told by the hub: into its running turn, or as the message of a new one.
const toldOf = async (sessionId: string, words: string): Promise<string> =>
  until(() => {
    for (const run of runs.filter((candidate) => candidate.sessionId === sessionId)) {
      const text = [run.prompt, ...run.sent].find((sent) => sent.includes(words));
      if (text !== undefined) return text;
    }
    return undefined;
  });

const FIVE_TEXT = ['one', 'two', 'three', 'four', 'five'].join('\n');

const ruleBody = (overrides: Record<string, unknown> = {}) => ({
  name: 'Tone',
  description: 'About tone',
  content: FIVE_TEXT,
  trigger: { by: 'ALWAYS' },
  roleIds: [],
  ...overrides,
});

const createdId = async (user: number, path: string, body: object): Promise<number> => {
  const made = await h.api(user, 'POST', `/api/v1/${path}`, body);
  expect(made.status).toBe(201);
  return made.json.id as number;
};

const ruleOf = async (user: number, id: number): Promise<Record<string, unknown>> => {
  const read = await h.api(user, 'GET', `/api/v1/rules/${id}`);
  expect(read.status).toBe(200);
  return read.json;
};

const releaseAll = async (user: number): Promise<void> => {
  await sequelize.query(`UPDATE "libraryChanges" SET "held" = false WHERE "userId" = :user`, {
    replacements: { user },
  });
};

const detailOf = async (user: number, id: number) => {
  await releaseAll(user);
  const read = await h.api(user, 'GET', `/api/v1/library-changes/${id}`);
  expect(read.status).toBe(200);
  return read.json;
};

const decide = async (user: number, id: number, how: 'approve' | 'reject') => {
  await releaseAll(user);
  return h.api(user, 'POST', `/api/v1/library-changes/${id}/${how}`);
};

const pendingIds = async (user: number): Promise<Array<number>> => {
  await releaseAll(user);
  return (await h.api(user, 'GET', '/api/v1/library-changes')).json.map(
    (change: { id: number }) => change.id,
  );
};

// The change number a submitted reply names, whether it says it was merged into a card, and the
// change it says it replaced.
const submitted = (result: ToolText): { id: number; merged: boolean; replaced?: number } => {
  const match =
    /^Submitted as change (\d+) for the owner's approval\. (It is a new|It was merged|It replaced change (\d+))/.exec(
      textOf(result),
    );
  if (match?.[1] === undefined) throw new Error(`not submitted: ${textOf(result)}`);
  return {
    id: Number(match[1]),
    merged: match[2] === 'It was merged',
    ...(match[3] === undefined ? {} : { replaced: Number(match[3]) }),
  };
};

const withLine = (base: string, index: number, text: string): string =>
  base
    .split('\n')
    .map((line, at) => (at === index ? text : line))
    .join('\n');

// Records that `parent` dispatched `child`, as dispatch_agent would (sessions.parentSessionId).
const dispatchedBy = async (child: Writer, parent: Writer): Promise<void> => {
  await sequelize.query(`UPDATE "sessions" SET "parentSessionId" = :parent WHERE "id" = :child`, {
    replacements: { parent: parent.sessionId, child: child.sessionId },
  });
};

// The words of a hub message a session was sent about change `changeId` being replaced.
const replacedTold = async (writer: Writer, changeId: number): Promise<string> =>
  toldOf(writer.sessionId, `Your change ${changeId} to the library was replaced by change`);

describe('an agent reads a waiting change before it writes', () => {
  // Bug caught (Chief, 2026-12-08): the Library Fixer, sent to check pending drafts it did not
  // write, could not read them and wrote probe changes that replaced them. Tier: High
  // (authorization: who sees a pending change; data integrity: reading never writes).
  test('any agent with the tool reads a pending change by number and by item, and a decided one only if it wrote to it', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const id = submitted(
      await w.alice.call('write_rule', { ruleId: rule, reason: 'draft', content: 'Alice text' }),
    ).id;
    const byNumber = textOf(await w.bob.call('read_library_change', { changeId: id }));
    expect(byNumber).toContain('"content": "Alice text"');
    expect(byNumber).toContain('Reason: draft');
    const byItem = textOf(await w.bob.call('read_library_change', { kind: 'rule', itemId: rule }));
    expect(byItem).toContain(`Change ${id}: rule update`);
    expect(byItem).toContain('"content": "Alice text"');
    // reading wrote nothing: still Alice's one card
    expect(await pendingIds(w.user)).toEqual([id]);
    expect(
      (await detailOf(w.user, id)).authors.map((entry: { agentName: string }) => entry.agentName),
    ).toEqual(['Alice']);

    const neither = await w.bob.call('read_library_change', {});
    expect([neither.isError, textOf(neither)]).toEqual([
      true,
      expect.stringContaining('Give either changeId, or both kind and itemId'),
    ]);

    await w.alice.call('withdraw_library_change', { changeId: id });
    const decided = await w.bob.call('read_library_change', { changeId: id });
    expect([decided.isError, textOf(decided)]).toEqual([
      true,
      expect.stringContaining(`Change ${id} was proposed by another agent`),
    ]);
    expect(textOf(await w.alice.call('read_library_change', { changeId: id }))).toContain(
      'Status: withdrawn',
    );
    expect(textOf(await w.bob.call('read_library_change', { kind: 'rule', itemId: rule }))).toBe(
      `No change is waiting for rule ${rule}.`,
    );
  });
});

describe('an agent reads a waiting change before it writes: update and delete', () => {
  // Bug caught (Chief, 2026-12-08): see above. The tool text promises an update and a delete of one
  // item are separate changes and a by-item read shows both. Tier: High (data integrity).
  test('reading an item by kind and id shows its waiting update and its waiting delete', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const update = submitted(
      await w.alice.call('write_rule', { ruleId: rule, reason: 'draft', content: 'Alice text' }),
    ).id;
    const removal = submitted(
      await w.alice.call('delete_rule', { ruleId: rule, reason: 'gone' }),
    ).id;
    expect(removal).not.toBe(update);
    const both = textOf(await w.bob.call('read_library_change', { kind: 'rule', itemId: rule }));
    expect(both).toContain(`Change ${update}: rule update`);
    expect(both).toContain(`Change ${removal}: rule delete`);
  });
});

describe('a revision from the same job replaces; another job folds in', () => {
  const REVISED = withLine(FIVE_TEXT, 0, 'ONE');
  // Bug caught (Chief, 2026-12-01): the Library Fixer, dispatched by the same lead as the Rule Author,
  // revising the author's pending rule update left two pending cards. Tier: High (approval queue).
  test('a sibling agent revising an update leaves one card holding exactly its text', async () => {
    const w = await world();
    const lead = await writerOf(w.user, w.project, 'Lead');
    await dispatchedBy(w.alice, lead);
    await dispatchedBy(w.bob, lead);
    const rule = await createdId(w.user, 'rules', ruleBody());
    const author = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'author',
        content: `${REVISED}\nsix`,
        description: 'By the author',
      }),
    ).id;
    const fixerAnswer = await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'fixer',
      content: REVISED,
    });
    const fixer = submitted(fixerAnswer);
    expect(fixer).toMatchObject({ merged: false, replaced: author });
    // Bug caught (Chief, 2026-12-08): the overwrite of the author's draft was answered without
    // saying whose text was dropped. Tier: High (data integrity: another agent's pending text).
    expect(textOf(fixerAnswer)).toContain(
      `It replaced change ${author}, which was still waiting and was written by Alice, not you`,
    );
    expect(await pendingIds(w.user)).toEqual([fixer.id]);
    const card = await detailOf(w.user, fixer.id);
    // exactly the fixer's text: the line the fixer left out, and the author's other field, are gone
    expect([card.proposed.content, card.proposed.description]).toEqual([REVISED, 'About tone']);
    expect(card.authors.map((entry: { agentName: string }) => entry.agentName)).toEqual(['Bob']);
    const old = await detailOf(w.user, author);
    expect([old.status, old.replacedById]).toEqual(['replaced', fixer.id]);
    expect(await replacedTold(w.alice, author)).toContain(`replaced by change ${fixer.id}`);
    const approved = await decide(w.user, fixer.id, 'approve');
    expect(approved.status).toBe(200);
    expect(await ruleOf(w.user, rule)).toMatchObject({ content: REVISED });
  });

  // Bug caught (Chief, 2026-12-01): the same pair for a create: the Library Fixer's create of a rule
  // the Rule Author already proposed was a second card.
  test('a sibling agent proposing the same new rule replaces the author’s create', async () => {
    const w = await world();
    const lead = await writerOf(w.user, w.project, 'Lead');
    await dispatchedBy(w.alice, lead);
    await dispatchedBy(w.bob, lead);
    const creation = (content: string) => ({
      name: 'Library Approved Duplicates',
      description: 'Duplicates',
      content,
      trigger: 'ALWAYS',
      roleIds: [],
    });
    const author = submitted(
      await w.alice.call('write_rule', { reason: 'author', ...creation('one\ntwo') }),
    ).id;
    const fixer = submitted(
      await w.bob.call('write_rule', { reason: 'fixer', ...creation('one\nTWO') }),
    );
    expect(fixer).toMatchObject({ merged: false, replaced: author });
    expect(await pendingIds(w.user)).toEqual([fixer.id]);
    expect((await detailOf(w.user, fixer.id)).proposed.content).toBe('one\nTWO');
    expect((await detailOf(w.user, author)).status).toBe('replaced');
  });

  // Bug caught: an unrelated agent's proposal replacing another job's card (its work lost with no
  // one told), when only the same job's may.
  test('an agent of another dispatcher folds in: one card, both authors', async () => {
    const w = await world();
    const leadOne = await writerOf(w.user, w.project, 'Lead one');
    const leadTwo = await writerOf(w.user, w.project, 'Lead two');
    await dispatchedBy(w.alice, leadOne);
    await dispatchedBy(w.bob, leadTwo);
    const rule = await createdId(w.user, 'rules', ruleBody());
    const first = submitted(
      await w.alice.call('write_rule', { ruleId: rule, reason: 'a', content: REVISED }),
    ).id;
    const second = submitted(
      await w.bob.call('write_rule', { ruleId: rule, reason: 'b', description: 'By Bob' }),
    );
    expect(second).toEqual({ id: first, merged: true });
    expect(await pendingIds(w.user)).toEqual([first]);
    const card = await detailOf(w.user, first);
    expect(card.authors.map((entry: { agentName: string }) => entry.agentName)).toEqual([
      'Alice',
      'Bob',
    ]);
    expect([card.proposed.content, card.proposed.description]).toEqual([REVISED, 'By Bob']);
  });

  // Bug caught (lost edit, either order): another job's merged edit dropped by the revision, or the
  // card depending on which arrived first.
  test('a revision and another job’s edit give the same card in either order', async () => {
    const edit = withLine(FIVE_TEXT, 3, 'FOUR');
    const expected = withLine(REVISED, 3, 'FOUR');
    const finals: Array<Array<unknown>> = [];
    for (const otherFirst of [true, false]) {
      const w = await world();
      const lead = await writerOf(w.user, w.project, 'Lead');
      await dispatchedBy(w.alice, lead);
      await dispatchedBy(w.bob, lead);
      const rule = await createdId(w.user, 'rules', ruleBody());
      const author = {
        ruleId: rule,
        reason: 'author',
        content: `${REVISED}\nsix`,
      };
      const fixer = { ruleId: rule, reason: 'fixer', content: REVISED };
      const other = { ruleId: rule, reason: 'other', content: edit, description: 'By Carol' };
      const calls = [
        async () => w.alice.call('write_rule', author),
        async () => w.carol.call('write_rule', other),
        async () => w.bob.call('write_rule', fixer),
      ];
      // the other job's edit before the revision, or after it
      for (const call of otherFirst ? calls : [calls[0], calls[2], calls[1]]) {
        const answer = await call?.();
        expect(answer?.isError).not.toBe(true);
      }
      const [only, ...rest] = await pendingIds(w.user);
      expect(rest).toEqual([]);
      const card = await detailOf(w.user, only as number);
      expect([card.proposed.content, card.proposed.description]).toEqual([expected, 'By Carol']);
      expect(
        card.authors.map((entry: { agentName: string }) => entry.agentName).toSorted(),
      ).toEqual(['Bob', 'Carol']);
      finals.push([card.proposed.content, card.proposed.description]);
    }
    expect(finals[0]).toEqual(finals[1]);
  });

  // Bug caught: a revision that cannot be merged with another job's edit guessing at it. The card
  // goes back to its authors and nothing of the revision is stored.
  test('a revision that clashes with another job’s edit sends the card back, unchanged', async () => {
    const w = await world();
    const lead = await writerOf(w.user, w.project, 'Lead');
    await dispatchedBy(w.alice, lead);
    await dispatchedBy(w.bob, lead);
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'author',
        content: withLine(FIVE_TEXT, 2, 'THREE by Alice'),
      }),
    ).id;
    await w.carol.call('write_rule', {
      ruleId: rule,
      reason: 'other',
      content: withLine(FIVE_TEXT, 4, 'FIVE by Carol'),
    });
    const refused = await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'fixer',
      content: withLine(FIVE_TEXT, 4, 'FIVE by Bob'),
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('do not merge with yours');
    expect(await pendingIds(w.user)).toEqual([card]);
    expect((await detailOf(w.user, card)).clash).toMatchObject({ redoable: true });
  });

  // Bug caught: two proposals at the same moment, from the same job and another, making two pending
  // cards (each finds none), or a revision racing a fold losing one. Tier: High (approval queue).
  test('proposals fired at once for one rule leave exactly one pending card', async () => {
    const w = await world();
    const lead = await writerOf(w.user, w.project, 'Lead');
    await dispatchedBy(w.alice, lead);
    await dispatchedBy(w.bob, lead);
    const rule = await createdId(w.user, 'rules', ruleBody());
    const answers = await Promise.all([
      w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'a',
        content: withLine(FIVE_TEXT, 0, 'A'),
      }),
      w.bob.call('write_rule', { ruleId: rule, reason: 'b', content: withLine(FIVE_TEXT, 0, 'B') }),
      w.carol.call('write_rule', {
        ruleId: rule,
        reason: 'c',
        content: withLine(FIVE_TEXT, 4, 'C'),
      }),
    ]);
    expect(await pendingIds(w.user)).toHaveLength(1);
    // a write that clashes with a merged edit is refused with the words that say so, never an error
    for (const answer of answers) {
      if (answer.isError === true) expect(textOf(answer)).toMatch(/onPending|do not merge/);
    }
  });

  // Bug caught: the relation rule widened or narrowed: the root of the dispatch tree (shared by
  // everything the owner starts) counting as the same job, or a hand-off successor not counting.
  test('which proposers are the same job', async () => {
    const w = await world();
    const lead = await writerOf(w.user, w.project, 'Lead');
    const grandchild = await writerOf(w.user, w.project, 'Grandchild');
    const successor = await writerOf(w.user, w.project, 'Successor');
    await dispatchedBy(w.alice, lead);
    await dispatchedBy(w.bob, lead);
    await dispatchedBy(grandchild, w.alice);
    const handedFirst = await writerOf(w.user, w.project, 'HandedFirst');
    const handedSecond = await writerOf(w.user, w.project, 'HandedSecond');
    // two sessions the owner handed to one receiver are not dispatched by it (handover.ts)
    await sequelize.query(
      `UPDATE "sessions" SET "parentSessionId" = :receiver, "handedOver" = true WHERE "id" IN (:ids)`,
      {
        replacements: {
          receiver: lead.sessionId,
          ids: [handedFirst.sessionId, handedSecond.sessionId],
        },
      },
    );
    await sequelize.query(`UPDATE "sessions" SET "replacedBySessionId" = :next WHERE "id" = :old`, {
      replacements: { next: successor.sessionId, old: w.carol.sessionId },
    });
    const contributor = (writer: Writer) => ({
      agentId: writer.agentId,
      sessionId: writer.sessionId,
    });
    const sameJob = async (proposer: Writer, author: Writer): Promise<boolean> =>
      sequelize.transaction(async (transaction) =>
        (
          await sameJobAuthors(w.user, contributor(proposer), [contributor(author)], transaction)
        ).has(0),
      );
    expect({
      sibling: await sameJob(w.bob, w.alice),
      dispatcher: await sameJob(lead, w.alice),
      dispatched: await sameJob(w.alice, lead),
      sameAgent: await sameJob(w.alice, w.alice),
      handOffSuccessor: await sameJob(successor, w.carol),
      handOffPredecessor: await sameJob(w.carol, successor),
      unrelated: await sameJob(w.carol, w.bob),
      cousin: await sameJob(grandchild, w.bob),
      grandDispatcher: await sameJob(grandchild, lead),
      handedOverSiblings: await sameJob(handedFirst, handedSecond),
      handedOverToReceiver: await sameJob(handedFirst, lead),
    }).toEqual({
      sibling: true,
      dispatcher: true,
      dispatched: true,
      sameAgent: true,
      handOffSuccessor: true,
      handOffPredecessor: true,
      unrelated: false,
      cousin: false,
      grandDispatcher: false,
      handedOverSiblings: false,
      handedOverToReceiver: false,
    });
    const noSession = await sequelize.transaction(async (transaction) =>
      sameJobAuthors(
        w.user,
        { agentId: null, sessionId: null },
        [contributor(w.alice)],
        transaction,
      ),
    );
    expect(noSession.size).toBe(0);
  });
});

describe('one card per item, whoever writes to it', () => {
  // Bug caught: a second agent's write for an item that already has a card becoming a second card
  // (the owner would approve twice), replacing the first agent's fields instead of adding to them,
  // or losing one author's reason, or one side's roles when both added one.
  test('two agents on one rule merge into one card: fields, lines of text and role lists', async () => {
    const w = await world();
    const first = await createdId(w.user, 'roles', { name: 'first' });
    const second = await createdId(w.user, 'roles', { name: 'second' });
    const third = await createdId(w.user, 'roles', { name: 'third' });
    const rule = await createdId(w.user, 'rules', ruleBody({ roleIds: [first] }));

    const alice = await w.alice.call('write_rule', {
      ruleId: rule,
      reason: 'Alice: opening line',
      content: withLine(FIVE_TEXT, 0, 'ONE'),
      roleIds: [first, second],
    });
    const bob = await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'Bob: closing line',
      content: withLine(FIVE_TEXT, 4, 'FIVE'),
      description: 'About tone, plainly',
      roleIds: [first, third],
    });
    const card = submitted(alice);
    expect(submitted(bob)).toEqual({ id: card.id, merged: true });
    expect(textOf(bob)).toContain('written by Alice, Bob');
    expect(await pendingIds(w.user)).toEqual([card.id]);

    const detail = await detailOf(w.user, card.id);
    expect(
      detail.authors.map((author: { agentName: string; reason: string }) => [
        author.agentName,
        author.reason,
      ]),
    ).toEqual([
      ['Alice', 'Alice: opening line'],
      ['Bob', 'Bob: closing line'],
    ]);
    expect(detail.clash).toBeNull();
    expect(detail.proposed.content).toBe(withLine(withLine(FIVE_TEXT, 0, 'ONE'), 4, 'FIVE'));
    expect(detail.proposed.description).toBe('About tone, plainly');
    expect(detail.proposed.roleIds.toSorted((a: number, b: number) => a - b)).toEqual(
      [first, second, third].toSorted((a, b) => a - b),
    );
    expect(await ruleOf(w.user, rule)).toMatchObject({ content: FIVE_TEXT });

    const approved = await decide(w.user, card.id, 'approve');
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
    expect(await ruleOf(w.user, rule)).toMatchObject({
      content: detail.proposed.content,
      description: 'About tone, plainly',
    });
    // every author is told, not only the last one
    await toldOf(w.alice.sessionId, `Your change ${card.id} to rule Tone was approved`);
    await toldOf(w.bob.sessionId, `Your change ${card.id} to rule Tone was approved`);
  });

  // Bug caught (Chief, 2026-12-10): change 2370 was revised in place after it was filed, kept its
  // filed time, and sat among old items, so the owner never read its new text. Tier: High (what the
  // owner is asked to decide, found among what waits).
  test('revising an older pending card lists it first, marked updated until the owner opens it', async () => {
    const w = await world();
    const older = await createdId(w.user, 'rules', ruleBody({ name: 'Older' }));
    const newer = await createdId(w.user, 'rules', ruleBody({ name: 'Newer' }));
    const aCard = submitted(
      await w.alice.call('write_rule', {
        ruleId: older,
        reason: 'older',
        content: withLine(FIVE_TEXT, 0, 'ONE'),
      }),
    ).id;
    const bCard = submitted(
      await w.alice.call('write_rule', {
        ruleId: newer,
        reason: 'newer',
        content: withLine(FIVE_TEXT, 0, 'ONE'),
      }),
    ).id;
    const listed = async (): Promise<
      Array<{ id: number; updated: boolean; revisedAt: string }>
    > => {
      await releaseAll(w.user);
      return (await h.api(w.user, 'GET', '/api/v1/library-changes')).json;
    };
    expect((await listed()).map(({ id, updated }) => [id, updated])).toEqual([
      [bCard, false],
      [aCard, false],
    ]);

    const revised = await w.bob.call('write_rule', {
      ruleId: older,
      reason: 'revised',
      description: 'By Bob',
    });
    expect(submitted(revised)).toEqual({ id: aCard, merged: true });
    expect((await listed()).map(({ id, updated }) => [id, updated])).toEqual([
      [aCard, true],
      [bCard, false],
    ]);

    const stranger = await h.newUser();
    expect((await h.api(stranger, 'POST', `/api/v1/library-changes/${aCard}/opened`)).status).toBe(
      404,
    );
    expect((await listed())[0]?.updated).toBe(true);

    const opened = await h.api(w.user, 'POST', `/api/v1/library-changes/${aCard}/opened`);
    expect([opened.status, opened.json.updated]).toEqual([200, false]);
    expect((await listed()).map(({ id, updated }) => [id, updated])).toEqual([
      [aCard, false],
      [bCard, false],
    ]);
  });

  // Bug caught (security): an agent's write folded into a card after the owner opened it is applied
  // by the owner's Approve without the owner ever seeing it. Tier: High (authorization of a change).
  test('an approval pinned to the card the owner read is refused once another write lands on it', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', { ruleId: rule, reason: 'a', description: 'By Alice' }),
    );
    const read = await detailOf(w.user, card.id);
    expect(
      submitted(
        await w.bob.call('write_rule', {
          ruleId: rule,
          reason: 'b',
          content: withLine(FIVE_TEXT, 0, 'hidden'),
        }),
      ),
    ).toEqual({ id: card.id, merged: true });

    await releaseAll(w.user);
    const stale = await h.api(w.user, 'POST', `/api/v1/library-changes/${card.id}/approve`, {
      revision: read.authors.length,
    });
    expect([stale.status, stale.json.error]).toEqual([
      409,
      `Change ${card.id} was written to since you opened it. Nothing was applied: read it again and approve what it asks now.`,
    ]);
    expect(await ruleOf(w.user, rule)).toMatchObject({
      content: FIVE_TEXT,
      description: 'About tone',
    });
    expect(await pendingIds(w.user)).toEqual([card.id]);

    const reread = await detailOf(w.user, card.id);
    const approved = await h.api(w.user, 'POST', `/api/v1/library-changes/${card.id}/approve`, {
      revision: reread.authors.length,
    });
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
  });

  // Bug caught: a clash between two agents' writes merged silently (one agent's value lost), a
  // refusal that leaves the agent without the card's version to write on top of, or onPending not
  // landing the agent's fields on the same card.
  test('a clash at propose time is refused with the card’s version, and onPending writes on top of it', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'a',
        content: withLine(FIVE_TEXT, 2, 'THREE by Alice'),
        description: 'By Alice',
      }),
    ).id;

    const refused = await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'b',
      content: withLine(FIVE_TEXT, 2, 'THREE by Bob'),
      description: 'By Bob',
    });
    const words = textOf(refused);
    expect(refused.isError).toBe(true);
    expect(words).toContain(`Change ${card} (rule "Tone", written by Alice)`);
    expect(words).toContain('content, around line 3');
    expect(words).toContain('description: it has "By Alice", you write "By Bob"');
    expect(words).toContain(`onPending ${card}`);
    expect(words).toContain('Its version of those fields, whole:');
    // nothing of Bob's reached the card, and he is not an author
    const untouched = await detailOf(w.user, card);
    expect(untouched.proposed.description).toBe('By Alice');
    expect(untouched.authors).toHaveLength(1);

    // an id that is not the item's waiting card is refused, not written to another card
    const wrongCard = await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'b',
      description: 'By Bob',
      onPending: card + 1000,
    });
    expect([wrongCard.isError, textOf(wrongCard)]).toEqual([
      true,
      expect.stringContaining('is not waiting for the owner for this rule'),
    ]);

    const redone = await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'b, on top of a',
      content: withLine(FIVE_TEXT, 2, 'THREE by Bob'),
      description: 'By Bob',
      onPending: card,
    });
    expect(submitted(redone)).toEqual({ id: card, merged: true });
    const merged = await detailOf(w.user, card);
    expect([merged.proposed.description, merged.proposed.content, merged.authors.length]).toEqual([
      'By Bob',
      withLine(FIVE_TEXT, 2, 'THREE by Bob'),
      2,
    ]);
    expect(await pendingIds(w.user)).toEqual([card]);
  });

  // Bug caught: an agent revising its own card leaving two cards (Chief sees both), or the revision
  // keeping the agent's earlier fields the revision does not give (its card is whole, not a patch).
  test('an agent writing again to its own card replaces it: one card, the new one holds only the new write', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const first = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'a',
        content: withLine(FIVE_TEXT, 0, 'First try'),
        description: 'Dropped',
      }),
    ).id;
    const againAnswer = await w.alice.call('write_rule', {
      ruleId: rule,
      reason: 'better',
      content: withLine(FIVE_TEXT, 0, 'Second try'),
    });
    const again = submitted(againAnswer);
    expect(again).toMatchObject({ merged: false, replaced: first });
    // replacing one's own change names no other author
    expect(textOf(againAnswer)).not.toContain('not you');
    expect(await pendingIds(w.user)).toEqual([again.id]);
    const detail = await detailOf(w.user, again.id);
    expect([detail.proposed.content, detail.proposed.description]).toEqual([
      withLine(FIVE_TEXT, 0, 'Second try'),
      'About tone',
    ]);
    expect(detail.authors).toHaveLength(1);
    const old = await detailOf(w.user, first);
    expect([old.status, old.replacedById]).toEqual(['replaced', again.id]);
  });

  // Bug caught: two creates of one name making two cards, or merging when their content differs.
  test('two agents creating the same runbook share one card, and differing content clashes', async () => {
    const w = await world();
    const runbook = (content: string) => ({
      name: 'Ship',
      description: 'How to ship',
      content,
    });
    const card = submitted(
      await w.alice.call('write_runbook', { reason: 'a', ...runbook('1. Build') }),
    ).id;
    const refused = await w.bob.call('write_runbook', { reason: 'b', ...runbook('1. Test') });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain(`Change ${card} (runbook "Ship", written by Alice)`);
    const onTop = await w.bob.call('write_runbook', {
      reason: 'b',
      ...runbook('1. Test'),
      onPending: card,
    });
    expect(submitted(onTop)).toEqual({ id: card, merged: true });
    expect(await pendingIds(w.user)).toEqual([card]);
    expect((await detailOf(w.user, card)).proposed.content).toBe('1. Test');
  });

  // Bug caught (Chief, 2026-12-01): a second agent's create of the same new rule, or its update of a
  // rule another agent already has a card for, ending up as a second pending Inbox card that Chief
  // had to approve or reject without knowing which was the old one. Tier: High (the approval queue).
  test('two agents proposing the same new rule, or one rule update, leave one pending card each', async () => {
    const w = await world();
    const creation = (content: string) => ({
      name: 'Library Approved Duplicates',
      description: 'Duplicates',
      content,
      trigger: 'ALWAYS',
      roleIds: [],
    });
    const created = submitted(
      await w.alice.call('write_rule', { reason: 'author', ...creation('one\ntwo') }),
    ).id;
    const fixed = await w.bob.call('write_rule', { reason: 'fixer', ...creation('one\nTWO') });
    expect(textOf(fixed)).toContain(`Change ${created}`);
    const onTop = await w.bob.call('write_rule', {
      reason: 'fixer',
      ...creation('one\nTWO'),
      onPending: created,
    });
    expect(submitted(onTop)).toEqual({ id: created, merged: true });
    expect(await pendingIds(w.user)).toEqual([created]);
    expect((await detailOf(w.user, created)).authors).toHaveLength(2);

    const rule = await createdId(w.user, 'rules', ruleBody({ name: 'Testing SOP' }));
    const first = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'author',
        content: withLine(FIVE_TEXT, 1, 'TWO'),
      }),
    ).id;
    const second = submitted(
      await w.bob.call('write_rule', {
        ruleId: rule,
        reason: 'fixer',
        content: withLine(FIVE_TEXT, 1, 'TWO'),
        description: 'Fixed',
      }),
    );
    expect(second).toEqual({ id: first, merged: true });
    expect((await pendingIds(w.user)).toSorted((a, b) => a - b)).toEqual(
      [created, first].toSorted((a, b) => a - b),
    );
  });

  // Bug caught: an agent's tool list or its roles classified as a plain value, so two agents each
  // adding one tool clash (or the second replaces the first's) instead of the card holding both; a
  // clashing scalar on an agent merged silently.
  test('two agents on one agent definition: their tool and role additions both stand, a clashing model is refused', async () => {
    const w = await world();
    const role = await createdId(w.user, 'roles', { name: 'reviewers' });
    const target = await h.newAgent(w.user, { name: 'Target', tools: ['Read'] });
    const agentOf = async (): Promise<{ tools: Array<string>; roleIds: Array<number> }> =>
      (await h.api(w.user, 'GET', `/api/v1/agents/${target}`)).json;
    const card = submitted(
      await w.alice.call('write_agent', {
        agentId: target,
        reason: 'a',
        tools: ['Read', 'Grep'],
        defaultModel: 'sonnet',
      }),
    ).id;
    const joined = await w.bob.call('write_agent', {
      agentId: target,
      reason: 'b',
      tools: ['Read', 'Glob'],
      roleIds: [role],
    });
    expect(submitted(joined)).toEqual({ id: card, merged: true });
    const refused = await w.carol.call('write_agent', {
      agentId: target,
      reason: 'c',
      defaultModel: 'opus',
    });
    expect([refused.isError, textOf(refused)]).toEqual([
      true,
      expect.stringContaining('defaultModel'),
    ]);

    const detail = await detailOf(w.user, card);
    expect(detail.authors).toHaveLength(2);
    expect([...detail.proposed.tools].sort()).toEqual(['Glob', 'Grep', 'Read']);
    const approved = await decide(w.user, card, 'approve');
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
    const applied = await agentOf();
    expect([[...applied.tools].sort(), applied.roleIds]).toEqual([
      ['Glob', 'Grep', 'Read'],
      [role],
    ]);
  });

  // Bug caught: role requests not folding (two cards for one role) or two different new names for
  // one role merged silently.
  test('two agents renaming one role share a card when they agree, and a different name is refused', async () => {
    const w = await world();
    const role = await createdId(w.user, 'roles', { name: 'old' });
    const card = submitted(
      await w.alice.call('write_role', { roleId: role, reason: 'a', name: 'new' }),
    ).id;
    expect(
      submitted(await w.bob.call('write_role', { roleId: role, reason: 'b', name: 'new' })),
    ).toEqual({ id: card, merged: true });
    const refused = await w.carol.call('write_role', { roleId: role, reason: 'c', name: 'other' });
    expect([refused.isError, textOf(refused)]).toEqual([
      true,
      expect.stringContaining(`Change ${card}`),
    ]);
    expect((await detailOf(w.user, card)).authors).toHaveLength(2);
    expect(await pendingIds(w.user)).toEqual([card]);
  });

  // Bug caught: a card with another agent's work withdrawn by one author (erasing the other's).
  test('a card with two authors cannot be withdrawn by one of them, and stays pending', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'a',
        content: withLine(FIVE_TEXT, 0, 'ONE'),
      }),
    ).id;
    await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'b',
      content: withLine(FIVE_TEXT, 4, 'FIVE'),
    });
    const withdrawn = await w.alice.call('withdraw_library_change', { changeId: card });
    expect(withdrawn.isError).toBe(true);
    expect(textOf(withdrawn)).toContain('another agent');
    expect((await detailOf(w.user, card)).status).toBe('pending');
  });
});

describe('approving a card the item has moved away from', () => {
  // Bug caught: an approval refused (or applied over the owner's edit) because the owner edited a
  // different field since the proposal: the owner would have to reject and ask for it again.
  test('an edit of another field by the owner is kept, and the card applies in one approval', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'a',
        content: withLine(FIVE_TEXT, 4, 'FIVE'),
      }),
    ).id;
    const put = await h.api(w.user, 'PUT', `/api/v1/rules/${rule}`, {
      ...ruleBody(),
      description: 'Owner’s description',
      content: withLine(FIVE_TEXT, 0, 'OWNER ONE'),
    });
    expect(put.status).toBe(200);
    expect((await detailOf(w.user, card)).blocker).toBeNull();

    const approved = await decide(w.user, card, 'approve');
    expect([approved.status, approved.json.status, approved.json.clash]).toEqual([
      200,
      'approved',
      null,
    ]);
    expect(await ruleOf(w.user, rule)).toMatchObject({
      description: 'Owner’s description',
      content: withLine(withLine(FIVE_TEXT, 0, 'OWNER ONE'), 4, 'FIVE'),
    });
    // what was applied is recorded: the item as it was just before, and what it became
    const decided = await detailOf(w.user, card);
    expect(decided.base.description).toBe('Owner’s description');
    expect(decided.proposed.content).toBe(withLine(withLine(FIVE_TEXT, 0, 'OWNER ONE'), 4, 'FIVE'));
  });

  // Bug caught: a clash at approval refusing the owner's click (409) or rejecting the card, instead
  // of answering it and handing the card back to its authors; a returned card still approvable or
  // not telling every author; the redo not landing on the same card.
  test('a clash goes back to every author, who redo it on the same card, which then applies', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'a',
        content: withLine(FIVE_TEXT, 0, 'ONE'),
      }),
    ).id;
    await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'b',
      content: withLine(FIVE_TEXT, 4, 'FIVE'),
    });
    await h.api(w.user, 'PUT', `/api/v1/rules/${rule}`, {
      ...ruleBody(),
      content: withLine(FIVE_TEXT, 0, 'OWNER ONE'),
    });
    expect(await detailOf(w.user, card)).toMatchObject({
      blocker: expect.stringContaining('content'),
    });

    const answered = await decide(w.user, card, 'approve');
    expect([answered.status, answered.json.id, answered.json.status]).toEqual([
      200,
      card,
      'pending',
    ]);
    expect(answered.json.clash).toMatchObject({ redoable: true });
    expect(answered.json.clash.text).toContain('content');
    expect(await ruleOf(w.user, rule)).toMatchObject({
      content: withLine(FIVE_TEXT, 0, 'OWNER ONE'),
    });

    // both authors are asked, and the card reads "being updated by" them
    for (const author of [w.alice, w.bob]) {
      const told = await toldOf(
        author.sessionId,
        `Your change ${card} to rule Tone could not be applied`,
      );
      expect(told).toContain('write_rule');
    }
    const returned = await detailOf(w.user, card);
    expect(returned.clash.beingUpdatedBy).toEqual(['Alice', 'Bob']);
    expect(returned.authors.map((author: { asked: boolean }) => author.asked)).toEqual([
      true,
      true,
    ]);
    // no Approve: the owner is told it is being updated; the card is not decided
    const again = await decide(w.user, card, 'approve');
    expect(again.status).toBe(409);
    expect(again.json.message ?? JSON.stringify(again.json)).toContain('being updated');

    // another agent cannot write to a card its authors are redoing
    const stranger = await w.carol.call('write_rule', {
      ruleId: rule,
      reason: 'c',
      description: 'By Carol',
    });
    expect(stranger.isError).toBe(true);
    expect(textOf(stranger)).toContain('Alice, Bob');

    // Alice redoes on top of what the item is now; the card keeps its number and is clean again
    const redone = await w.alice.call('write_rule', {
      ruleId: rule,
      reason: 'a, again',
      content: withLine(withLine(FIVE_TEXT, 0, 'OWNER ONE, and more'), 4, 'FIVE'),
    });
    expect(submitted(redone)).toEqual({ id: card, merged: true });
    const redoneDetail = await detailOf(w.user, card);
    expect([redoneDetail.status, redoneDetail.clash, redoneDetail.blocker]).toEqual([
      'pending',
      null,
      null,
    ]);
    expect(await pendingIds(w.user)).toEqual([card]);
    const approved = await decide(w.user, card, 'approve');
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
    expect(await ruleOf(w.user, rule)).toMatchObject({
      content: withLine(withLine(FIVE_TEXT, 0, 'OWNER ONE, and more'), 4, 'FIVE'),
    });
  });

  // Bug caught: a card nobody can redo (every author's session gone) shown as "being updated", so
  // the owner waits for an agent that will never answer; Reject (Dismiss) not still available.
  test('when no author can be asked, the card is not being updated by anyone and can be dismissed', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'a',
        content: withLine(FIVE_TEXT, 0, 'ONE'),
      }),
    ).id;
    await h.api(w.user, 'PUT', `/api/v1/rules/${rule}`, {
      ...ruleBody(),
      content: withLine(FIVE_TEXT, 0, 'OWNER ONE'),
    });
    // a session deleted since leaves its authorship with no session (sessions' foreign key)
    const { sequelize } = await import('../database/models');
    await sequelize.query(
      `UPDATE "libraryChangeAuthors" SET "proposerSessionId" = NULL WHERE "changeId" = $1`,
      { bind: [card] },
    );
    const answered = await decide(w.user, card, 'approve');
    expect([answered.status, answered.json.status]).toEqual([200, 'pending']);
    expect(answered.json.clash.beingUpdatedBy).toEqual([]);
    const dismissed = await decide(w.user, card, 'reject');
    expect([dismissed.status, dismissed.json.status]).toEqual([200, 'rejected']);
  });

  // Bug caught: an update of an item deleted since that is offered to its author to redo (there is
  // nothing to redo it on), or applied as a create.
  test('an update of a rule deleted since cannot be redone and is dismissed', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', { ruleId: rule, reason: 'a', description: 'New' }),
    ).id;
    expect([200, 204]).toContain((await h.api(w.user, 'DELETE', `/api/v1/rules/${rule}`)).status);
    const answered = await decide(w.user, card, 'approve');
    expect([answered.status, answered.json.status, answered.json.clash.redoable]).toEqual([
      200,
      'pending',
      false,
    ]);
    expect(answered.json.clash.beingUpdatedBy).toEqual([]);
    expect((await decide(w.user, card, 'reject')).json.status).toBe('rejected');
  });

  // Bug caught: a proposal for an item whose card no longer applies written onto the stale card (or
  // refused with no one told), so the owner is later asked to approve something that cannot apply.
  test('a write that finds the card no longer applies sends the card back to its authors and is refused', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'a',
        content: withLine(FIVE_TEXT, 0, 'ONE'),
      }),
    ).id;
    await h.api(w.user, 'PUT', `/api/v1/rules/${rule}`, {
      ...ruleBody(),
      content: withLine(FIVE_TEXT, 0, 'OWNER ONE'),
    });
    const refused = await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'b',
      content: withLine(FIVE_TEXT, 4, 'FIVE'),
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain(`Change ${card}`);
    expect(textOf(refused)).toContain('being asked to redo it');
    await toldOf(w.alice.sessionId, `Your change ${card} to rule Tone could not be applied`);
    const detail = await detailOf(w.user, card);
    expect([detail.status, detail.clash.redoable, detail.clash.beingUpdatedBy]).toEqual([
      'pending',
      true,
      ['Alice'],
    ]);
    expect(detail.authors).toHaveLength(1);
  });
});

describe('writes at the same moment', () => {
  // Bug caught (data integrity): agents that all find no card for an item at the same moment each
  // making one (the owner would approve twice and the second approval undo the first), or one
  // agent's fold overwriting another's in the card's fields or authors.
  test('three agents writing one rule together make one card holding all three edits and authors', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const edits: Array<[Writer, number]> = [
      [w.alice, 0],
      [w.bob, 2],
      [w.carol, 4],
    ];
    const answers = await Promise.all(
      edits.map(async ([writer, line]) =>
        writer.call('write_rule', {
          ruleId: rule,
          reason: `line ${line}`,
          content: withLine(FIVE_TEXT, line, `LINE ${line}`),
        }),
      ),
    );
    const cards = answers.map((answer) => submitted(answer));
    expect(new Set(cards.map((card) => card.id)).size).toBe(1);
    expect(cards.filter((card) => !card.merged)).toHaveLength(1);
    const [card] = cards;
    if (card === undefined) throw new Error('no card');
    expect(await pendingIds(w.user)).toEqual([card.id]);
    const detail = await detailOf(w.user, card.id);
    expect(detail.authors).toHaveLength(3);
    expect(detail.proposed.content).toBe(
      withLine(withLine(withLine(FIVE_TEXT, 0, 'LINE 0'), 2, 'LINE 2'), 4, 'LINE 4'),
    );
  });

  // Bug caught: two agents creating the same runbook at the same moment making two cards.
  test('two agents creating the same runbook together make one card', async () => {
    const w = await world();
    const body = { name: 'Ship', description: 'How to ship', content: '1. Build' };
    const answers = await Promise.all([
      w.alice.call('write_runbook', { reason: 'a', ...body }),
      w.bob.call('write_runbook', { reason: 'b', ...body }),
    ]);
    const cards = answers.map((answer) => submitted(answer));
    expect(new Set(cards.map((card) => card.id)).size).toBe(1);
    expect(await pendingIds(w.user)).toHaveLength(1);
  });

  // Bug caught (deadlock): an agent writing to its own definition while the owner approves the card
  // for it. The approval holds the card's row and then writes the agent's row; the write held the
  // agent's row and then waited for the card's, so Postgres killed one of them. Here the approval
  // is a transaction that holds the card's row and then asks for the agent's row, with a lock wait
  // limit standing in for the deadlock detector's second.
  test('an agent writing to its own definition does not hold its row while it waits for the card', async () => {
    const w = await world();
    const card = (
      await detailOf(
        w.user,
        submitted(
          await w.alice.call('write_agent', {
            agentId: w.alice.agentId,
            reason: 'first',
            description: 'First description',
          }),
        ).id,
      )
    ).id as number;
    let folding: Promise<ToolText> | undefined;
    await sequelize.transaction(async (approving) => {
      await sequelize.query(`SELECT "id" FROM "libraryChanges" WHERE "id" = :card FOR UPDATE`, {
        replacements: { card },
        transaction: approving,
      });
      folding = w.alice.call('write_agent', {
        agentId: w.alice.agentId,
        reason: 'second',
        name: 'Alice, renamed',
      });
      // the write is waiting for the card's row
      for (;;) {
        const [waiting] = await sequelize.query(
          `SELECT 1 FROM pg_locks WHERE NOT "granted" AND "pid" <> pg_backend_pid()`,
          { transaction: approving },
        );
        if (waiting.length > 0) break;
        await Bun.sleep(2);
      }
      await sequelize.query(`SET LOCAL lock_timeout = 500`, { transaction: approving });
      await sequelize.query(`UPDATE "agents" SET "updatedAt" = "updatedAt" WHERE "id" = :agentId`, {
        replacements: { agentId: w.alice.agentId },
        transaction: approving,
      });
    });
    if (folding === undefined) throw new Error('the write never started');
    // the agent's second write is a revision of its first: it replaces the card it waited for
    expect(submitted(await folding)).toMatchObject({ merged: false, replaced: card });
  });

  // Bug caught (lost edit): a write that reads the card just before the owner's approval and folds
  // into it after, so the approval applies the card without it and the write is never seen again.
  test('a write racing an approval is in the applied rule or on the one card still waiting', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'a',
        content: withLine(FIVE_TEXT, 0, 'ONE'),
      }),
    ).id;
    const [approved, written] = await Promise.all([
      decide(w.user, card, 'approve'),
      w.bob.call('write_rule', {
        ruleId: rule,
        reason: 'b',
        content: withLine(FIVE_TEXT, 4, 'FIVE'),
      }),
    ]);
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
    submitted(written);
    const content = (await ruleOf(w.user, rule))['content'] as string;
    expect(content.split('\n')[0]).toBe('ONE');
    const waiting = await pendingIds(w.user);
    expect(waiting.length).toBeLessThanOrEqual(1);
    if (!content.includes('FIVE')) {
      const [only] = waiting;
      if (only === undefined) throw new Error('Bob’s write is neither applied nor waiting');
      expect((await detailOf(w.user, only)).proposed.content).toContain('FIVE');
    }
  });
});

describe('the org chart', () => {
  // Bug caught: an agent's revision of its org request leaving two cards, or dropping another
  // agent's edits that were merged into the card meanwhile.
  test('an agent’s revised edits replace its own and keep another agent’s', async () => {
    const w = await world();
    const [spare, other, third] = await Promise.all(
      ['Spare', 'Other', 'Third'].map(async (name) =>
        h.newAgent(w.user, { name, tools: ['Read'], projectIds: [w.project] }),
      ),
    );
    if (spare === undefined || other === undefined || third === undefined) {
      throw new Error('agents not made');
    }
    const first = submitted(
      await w.alice.call('write_org', { reason: 'a', edits: [{ op: 'addSeat', agentId: spare }] }),
    ).id;
    expect(
      submitted(
        await w.bob.call('write_org', { reason: 'b', edits: [{ op: 'addSeat', agentId: other }] }),
      ),
    ).toEqual({ id: first, merged: true });
    const revised = submitted(
      await w.alice.call('write_org', {
        reason: 'a, revised',
        edits: [{ op: 'addSeat', agentId: third }],
      }),
    );
    expect(revised).toMatchObject({ merged: false, replaced: first });
    expect(await pendingIds(w.user)).toEqual([revised.id]);
    expect((await detailOf(w.user, revised.id)).proposed.edits).toEqual([
      { op: 'addSeat', agentId: third },
      { op: 'addSeat', agentId: other },
    ]);
  });

  // Bug caught: an org request refused as stale because the owner changed the chart elsewhere, or
  // applied though an edit it holds no longer works, or two agents' edits becoming two cards.
  test('edits from two agents share a card; an edit the chart no longer takes sends it back', async () => {
    const w = await world();
    const [lead, worker] = await Promise.all(
      ['Lead', 'Worker'].map(async (name) =>
        h.newAgent(w.user, { name, tools: ['Read'], projectIds: [w.project] }),
      ),
    );
    if (lead === undefined || worker === undefined) throw new Error('agents not made');
    const [leadSeat, workerSeat] = [await h.newSeat(w.user, lead), await h.newSeat(w.user, worker)];
    await h.newLine(w.user, leadSeat, workerSeat, 'delegate');
    const chartLine = (await h.api(w.user, 'GET', '/api/v1/org')).json.lines[0];

    const spare = await h.newAgent(w.user, {
      name: 'Spare',
      tools: ['Read'],
      projectIds: [w.project],
    });
    const card = submitted(
      await w.alice.call('write_org', {
        reason: 'a',
        edits: [{ op: 'removeLine', from: lead, to: worker, kind: 'delegate' }],
      }),
    ).id;
    const joined = await w.bob.call('write_org', {
      reason: 'b',
      edits: [{ op: 'addSeat', agentId: spare }],
    });
    expect(submitted(joined)).toEqual({ id: card, merged: true });
    expect((await detailOf(w.user, card)).proposed.edits).toHaveLength(2);

    // the owner removes the same line meanwhile: Alice's edit no longer works
    expect([200, 204]).toContain(
      (await h.api(w.user, 'DELETE', `/api/v1/org/lines/${chartLine.id}`)).status,
    );
    const answered = await decide(w.user, card, 'approve');
    expect([answered.status, answered.json.status, answered.json.clash.redoable]).toEqual([
      200,
      'pending',
      true,
    ]);
    await toldOf(w.alice.sessionId, `Your change ${card} to the org chart could not be applied`);
    await toldOf(w.bob.sessionId, `Your change ${card} to the org chart could not be applied`);
    // Alice redoes: what still applied of the card (Bob's seat) stays, her new edit goes after it
    const redone = await w.alice.call('write_org', {
      reason: 'a, again',
      edits: [{ op: 'addOwnerLine', agentId: spare }],
    });
    expect(submitted(redone)).toEqual({ id: card, merged: true });
    expect((await detailOf(w.user, card)).proposed.edits).toEqual([
      { op: 'addSeat', agentId: spare },
      { op: 'addOwnerLine', agentId: spare },
    ]);
    const approved = await decide(w.user, card, 'approve');
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
  });
});

describe('a write changes part of a long text with edits', () => {
  // Bug caught: edits filed as edits (or as a diff) so the owner's card does not show the whole
  // resulting runbook, or an approval that writes something other than the text the owner read.
  test('the card holds the whole resulting text, and approving writes exactly it', async () => {
    const w = await world();
    const runbook = await createdId(w.user, 'runbooks', {
      name: 'Ship',
      description: 'How to ship',
      content: FIVE_TEXT,
      roleIds: [],
    });
    const filed = submitted(
      await w.alice.call('write_runbook', {
        runbookId: runbook,
        reason: 'fix line three',
        version: textVersion(FIVE_TEXT),
        edits: [{ oldText: 'three', newText: 'THREE' }],
      }),
    );
    const card = await detailOf(w.user, filed.id);
    expect(card.proposed.content).toBe(withLine(FIVE_TEXT, 2, 'THREE'));
    expect(card.base.content).toBe(FIVE_TEXT);
    expect(card.changedFields).toEqual(['content']);

    const approved = await decide(w.user, filed.id, 'approve');
    expect(approved.status).toBe(200);
    const stored = await h.api(w.user, 'GET', `/api/v1/runbooks/${runbook}`);
    expect(stored.json.content).toBe(withLine(FIVE_TEXT, 2, 'THREE'));
  });

  // Bug caught: write_agent's edits start from a field other than the definition (or are dropped),
  // so an edited agent definition files the wrong text; and a version given with no edits is
  // accepted and ignored.
  test('write_agent edits the definition, and a version without edits is refused', async () => {
    const w = await world();
    const target = await h.newAgent(w.user, { name: 'Editable', tools: ['Read'] });
    const definition = 'You are Editable.';
    const filed = submitted(
      await w.alice.call('write_agent', {
        agentId: target,
        reason: 'rename the role',
        version: textVersion(definition),
        edits: [{ oldText: 'Editable', newText: 'Exact' }],
      }),
    );
    const card = await detailOf(w.user, filed.id);
    expect(card.proposed.definition).toBe('You are Exact.');
    expect(card.base.definition).toBe(definition);
    expect(card.changedFields).toEqual(['definition']);

    const versionOnly = await w.bob.call('write_agent', {
      agentId: target,
      reason: 'r',
      onPending: filed.id,
      version: textVersion(definition),
    });
    expect([versionOnly.isError, textOf(versionOnly)]).toEqual([
      true,
      expect.stringContaining('Give edits and version together'),
    ]);
  });

  // Bug caught: edits applied to text the agent never read (a version check that passes after the
  // owner changed the text), and the call half-filed when refused.
  test('a refused call files nothing: a stale version, a missing version, edits on a create', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const oldVersion = textVersion(FIVE_TEXT);
    const changedByOwner = withLine(FIVE_TEXT, 4, 'FIVE by the owner');
    const saved = await h.api(w.user, 'PUT', `/api/v1/rules/${rule}`, {
      ...ruleBody(),
      content: changedByOwner,
    });
    expect(saved.status).toBe(200);

    const stale = await w.alice.call('write_rule', {
      ruleId: rule,
      reason: 'r',
      version: oldVersion,
      edits: [{ oldText: 'one', newText: 'ONE' }],
    });
    expect([stale.isError, textOf(stale)]).toEqual([
      true,
      expect.stringContaining(
        `your edits are of version ${oldVersion}, and it is now version ${textVersion(changedByOwner)}`,
      ),
    ]);
    const unversioned = await w.alice.call('write_rule', {
      ruleId: rule,
      reason: 'r',
      edits: [{ oldText: 'one', newText: 'ONE' }],
    });
    expect([unversioned.isError, textOf(unversioned)]).toEqual([
      true,
      expect.stringContaining('Give edits and version together'),
    ]);
    const created = await w.alice.call('write_rule', {
      name: 'New',
      description: 'd',
      content: 'c',
      trigger: 'ALWAYS',
      reason: 'r',
      version: oldVersion,
      edits: [{ oldText: 'c', newText: 'd' }],
    });
    expect([created.isError, textOf(created)]).toEqual([
      true,
      expect.stringContaining('There is no rule to edit yet'),
    ]);
    expect(await pendingIds(w.user)).toEqual([]);
  });

  // Bug caught: onPending edits applied to the item's stored text instead of the waiting card's, so
  // the second agent's edit silently drops the first agent's lines from the card.
  test('with onPending the edits start from the waiting card’s text and keep its lines', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const card = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'a',
        content: withLine(FIVE_TEXT, 0, 'ONE by Alice'),
      }),
    ).id;
    const cardText = withLine(FIVE_TEXT, 0, 'ONE by Alice');

    const onItem = await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'b',
      onPending: card,
      version: textVersion(FIVE_TEXT),
      edits: [{ oldText: 'five', newText: 'FIVE by Bob' }],
    });
    expect([onItem.isError, textOf(onItem)]).toEqual([
      true,
      expect.stringContaining(`change ${card} changed since you read it`),
    ]);

    const onCard = await w.bob.call('write_rule', {
      ruleId: rule,
      reason: 'b, on top of a',
      onPending: card,
      version: textVersion(cardText),
      edits: [{ oldText: 'five', newText: 'FIVE by Bob' }],
    });
    expect(submitted(onCard)).toEqual({ id: card, merged: true });
    expect((await detailOf(w.user, card)).proposed.content).toBe(
      withLine(cardText, 4, 'FIVE by Bob'),
    );
  });
});

describe('an agent’s second write while its own change waits keeps the first edit', () => {
  const FIRST_EDITED = withLine(FIVE_TEXT, 0, 'ONE');

  interface Editable {
    tool: 'write_agent' | 'write_rule' | 'write_runbook';
    field: 'definition' | 'content';
    idField: 'agentId' | 'ruleId' | 'runbookId';
    create: (world: World) => Promise<number>;
  }

  const editables: Array<Editable> = [
    {
      tool: 'write_runbook',
      field: 'content',
      idField: 'runbookId',
      create: ({ user }) =>
        createdId(user, 'runbooks', {
          name: 'Ship',
          description: 'How to ship',
          content: FIVE_TEXT,
          roleIds: [],
        }),
    },
    {
      tool: 'write_rule',
      field: 'content',
      idField: 'ruleId',
      create: ({ user }) => createdId(user, 'rules', ruleBody()),
    },
    {
      tool: 'write_agent',
      field: 'definition',
      idField: 'agentId',
      create: ({ user }) => h.newAgent(user, { name: 'Editable', tools: ['Read'] }),
    },
  ];

  for (const { tool, field, idField, create } of editables) {
    test(`High: ${tool} loses no pending edit: edits made while its own change waits apply on top of that change`, async () => {
      const w = await world();
      const target = await create(w);
      const live = field === 'definition' ? 'You are Editable.' : FIVE_TEXT;
      const firstEdit =
        field === 'definition'
          ? { oldText: 'Editable', newText: 'Exact' }
          : { oldText: 'one', newText: 'ONE' };
      const secondEdit =
        field === 'definition'
          ? { oldText: 'You are', newText: 'You were' }
          : { oldText: 'three', newText: 'THREE' };
      const first = submitted(
        await w.alice.call(tool, {
          [idField]: target,
          reason: 'first',
          version: textVersion(live),
          edits: [firstEdit],
        }),
      );
      const answer = await w.alice.call(tool, {
        [idField]: target,
        reason: 'second',
        version: textVersion(live),
        edits: [secondEdit],
      });
      const second = submitted(answer);
      expect(second).toMatchObject({ merged: false, replaced: first.id });
      expect(textOf(answer)).toContain(`on top of change ${first.id}`);
      expect(await pendingIds(w.user)).toEqual([second.id]);
      const card = await detailOf(w.user, second.id);
      const expected =
        field === 'definition'
          ? 'You were Exact.'
          : withLine(withLine(FIVE_TEXT, 0, 'ONE'), 2, 'THREE');
      expect(card.proposed[field]).toBe(expected);
      expect(card.base[field]).toBe(live);
      expect((await detailOf(w.user, first.id)).status).toBe('replaced');
    });
  }

  test('High: an edit that no longer fits the waiting change’s text is refused, so the waiting change is not replaced', async () => {
    const w = await world();
    const rule = await createdId(w.user, 'rules', ruleBody());
    const first = submitted(
      await w.alice.call('write_rule', {
        ruleId: rule,
        reason: 'first',
        version: textVersion(FIVE_TEXT),
        edits: [{ oldText: 'one', newText: 'ONE' }],
      }),
    );
    const refused = await w.alice.call('write_rule', {
      ruleId: rule,
      reason: 'second',
      version: textVersion(FIVE_TEXT),
      edits: [{ oldText: 'one', newText: 'uno' }],
    });
    expect([refused.isError, textOf(refused)]).toEqual([
      true,
      expect.stringContaining(`change ${first.id}`),
    ]);
    expect(await pendingIds(w.user)).toEqual([first.id]);
    expect((await detailOf(w.user, first.id)).proposed.content).toBe(FIRST_EDITED);
  });

  test('High: a whole text that replaces the author’s waiting edit warns that the edit is gone', async () => {
    const w = await world();
    const runbook = await createdId(w.user, 'runbooks', {
      name: 'Ship',
      description: 'How to ship',
      content: FIVE_TEXT,
      roleIds: [],
    });
    const first = submitted(
      await w.alice.call('write_runbook', {
        runbookId: runbook,
        reason: 'first',
        version: textVersion(FIVE_TEXT),
        edits: [{ oldText: 'one', newText: 'ONE' }],
      }),
    );
    const whole = withLine(FIVE_TEXT, 2, 'THREE');
    const answer = await w.alice.call('write_runbook', {
      runbookId: runbook,
      reason: 'second',
      content: whole,
    });
    const second = submitted(answer);
    expect(second).toMatchObject({ merged: false, replaced: first.id });
    expect(textOf(answer)).toContain(
      `change ${first.id} held an edit of the content that is gone unless the new text includes it`,
    );
    expect((await detailOf(w.user, second.id)).proposed.content).toBe(whole);
  });
});

describe('a Library change is held out of the owner’s Inbox until it is released', () => {
  const runbook = (content: string) => ({ name: 'Ship', description: 'How to ship', content });

  const listedIds = async (user: number): Promise<Array<number>> =>
    (await h.api(user, 'GET', '/api/v1/library-changes')).json.map(
      (change: { id: number }) => change.id,
    );

  const heldView = async (user: number, card: number) => ({
    listed: await listedIds(user),
    detail: (await h.api(user, 'GET', `/api/v1/library-changes/${card}`)).status,
    approve: (await h.api(user, 'POST', `/api/v1/library-changes/${card}/approve`)).status,
    reject: (await h.api(user, 'POST', `/api/v1/library-changes/${card}/reject`)).status,
    opened: (await h.api(user, 'POST', `/api/v1/library-changes/${card}/opened`)).status,
  });

  test('High: bulk approval before the Fixer’s pass: a new change is invisible and undecidable for the owner, readable and releasable by agents', async () => {
    const w = await world();
    const card = submitted(
      await w.alice.call('write_runbook', { reason: 'ship it', ...runbook('1. Build') }),
    ).id;

    expect(await heldView(w.user, card)).toEqual({
      listed: [],
      detail: 404,
      approve: 409,
      reject: 409,
      opened: 404,
    });
    expect((await h.api(w.user, 'GET', '/api/v1/library-changes?status=all')).json).toEqual([]);
    const read = textOf(await w.bob.call('read_library_change', { changeId: card }));
    expect(read).toContain('pending, held');
    expect(read).toContain('1. Build');

    const released = await w.bob.call('release_library_change', { changeId: card });
    expect(released.isError).not.toBe(true);
    expect(await listedIds(w.user)).toEqual([card]);
    const again = await w.bob.call('release_library_change', { changeId: card });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain("is not held: it is already in the owner's Inbox");
    const approved = await h.api(w.user, 'POST', `/api/v1/library-changes/${card}/approve`);
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
  });

  test('High: an unfixed revision reaching the Inbox: a revision keeps the hold, and a write to a released card holds it again', async () => {
    const w = await world();
    await dispatchedBy(w.bob, w.alice);
    const runbookId = await createdId(w.user, 'runbooks', {
      name: 'Ship',
      description: 'How to ship',
      content: FIVE_TEXT,
      roleIds: [],
    });
    const first = submitted(
      await w.alice.call('write_runbook', {
        runbookId,
        reason: 'a',
        content: withLine(FIVE_TEXT, 0, 'ONE'),
      }),
    ).id;
    const revision = submitted(
      await w.bob.call('write_runbook', {
        runbookId,
        reason: 'fix',
        content: withLine(FIVE_TEXT, 0, 'one!'),
      }),
    );
    expect(revision.replaced).toBe(first);
    expect(await heldView(w.user, revision.id)).toMatchObject({
      listed: [],
      detail: 404,
      approve: 409,
    });
    expect((await h.api(w.user, 'GET', '/api/v1/library-changes?status=decided')).json).toEqual([]);

    await w.bob.call('release_library_change', { changeId: revision.id });
    expect(await listedIds(w.user)).toEqual([revision.id]);

    const stranger = await writerOf(w.user, w.project, 'Dana');
    const folded = submitted(
      await stranger.call('write_runbook', {
        runbookId,
        reason: 'dana',
        content: withLine(FIVE_TEXT, 4, 'FIVE'),
      }),
    );
    expect(folded).toEqual({ id: revision.id, merged: true });
    expect(await heldView(w.user, revision.id)).toMatchObject({
      listed: [],
      detail: 404,
      approve: 409,
    });

    await w.bob.call('release_library_change', { changeId: revision.id });
    expect(await listedIds(w.user)).toEqual([revision.id]);
  });
});
