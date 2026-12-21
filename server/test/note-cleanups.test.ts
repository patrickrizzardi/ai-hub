import { afterAll, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { textOf } from '../modules/claude/turnInput';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Notes cleanups (card #239; notes/cleanups.ts, sessions/noteCleanupStart.ts, sessions/
 * hubNoteCleanup.ts, transport/http/noteCleanups.ts): the real app, database, dispatch and
 * notes module, with the agent runner replaced by a stub (harness.ts) and the propose_notes_cleanup
 * tool called through the handler the cleanup session's run was given. Medium tier: one
 * integration test per contract. High tier (authorization, data integrity): the audience rule of
 * what a proposal may list, the cross-user negatives, the version check of an approval, and where
 * the tool's identity comes from.
 */

interface Run {
  sessionId: string;
  prompt: string;
  options: RunOptions;
}

const runs: Array<Run> = [];

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : textOf(prompt.at(-1) ?? '');

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  runs.push({ sessionId: session.id, prompt: newestText(prompt), options });
  const done = (async () => {
    await Bun.sleep(2);
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: 'done' }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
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
  return { send: () => null, cancel: () => undefined, done };
};

// every response here is whatever the endpoint answered; tests read fields off it directly
// oxlint-disable-next-line typescript/no-explicit-any -- see above
type Json = any;

let h: Harness;
let user = 0;
let stranger = 0;
let project = 0;
let otherProject = 0;
let role = 0;
let peer = 0;
let strangerAgent = 0;
let strangerProject = 0;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
  });
  [user, stranger] = await Promise.all([h.newUser(), h.newUser()]);
  await Promise.all([h.newAccount(user), h.newAccount(stranger)]);
  [project, otherProject, role, strangerProject] = await Promise.all([
    h.newProject(user, 'One'),
    h.newProject(user, 'Two'),
    h.newRole(user, 'Reviewer'),
    h.newProject(stranger, 'Theirs'),
  ]);
  peer = await h.newAgent(user, { name: 'Peer', roleIds: [role], projectIds: [project] });
  strangerAgent = await h.newAgent(stranger, { name: 'Theirs', projectIds: [strangerProject] });
});

afterAll(async () => {
  await h.stop();
});

let seq = 0;

// A fresh cleanup agent, holding the role, attached to the project.
const newCleanupAgent = async (): Promise<number> =>
  h.newAgent(user, {
    name: `Cleaner ${(seq += 1)}`,
    tools: ['Read'],
    roleIds: [role],
    projectIds: [project],
  });

interface Seed {
  agentId: number;
  title?: string;
  trigger?: 'ALWAYS' | 'RELEVANCE';
  share?: 'none' | 'role' | 'all';
  roleIds?: Array<number>;
  projectId?: number | null;
  headerTokens?: number;
  owner?: number;
}

// A note written through the notes module, with a stored header count when given.
const seedNote = async (seed: Seed): Promise<number> => {
  const { createNote } = await import('../modules/notes/notes');
  const { default: Note } = await import('../database/models/Note');
  seq += 1;
  const created = await createNote(
    seed.owner ?? user,
    {
      agentId: seed.agentId,
      title: seed.title ?? `Note about topic number ${seq} ${crypto.randomUUID().slice(0, 8)}`,
      readWhen: `Read when working on topic ${seq}`,
      body: `Body of note ${seq}.`,
      trigger: seed.trigger ?? 'ALWAYS',
      share: seed.share ?? 'none',
      roleIds: seed.roleIds ?? [],
      projectIds:
        seed.projectId === undefined ? [project] : seed.projectId === null ? [] : [seed.projectId],
    },
    { kind: 'owner' },
  );
  if (!created.ok) throw created.error;
  if (seed.headerTokens !== undefined) {
    await Note.update(
      { headerTokens: seed.headerTokens },
      { where: { id: created.value.id }, silent: true },
    );
  }
  return created.value.id;
};

const noteRow = async (id: number): Promise<Json> => {
  const { default: Note } = await import('../database/models/Note');
  const { default: NoteProject } = await import('../database/models/NoteProject');
  const row = (await Note.findByPk(id))?.get({ plain: true });
  const links = await NoteProject.findAll({ where: { noteId: id }, order: [['projectId', 'ASC']] });
  return row === undefined
    ? row
    : { ...row, projectIds: links.map((link) => Number(link.projectId)) };
};

const startCleanup = async (agentId: number, asUser = user, projectId = project): Promise<Json> =>
  h.api(asUser, 'POST', '/api/v1/note-cleanups/start', { agentId, projectId });

// The tool of the cleanup session's run, called through its handler as the CLI calls it.
const proposeIn = async (
  sessionId: string,
  input: Record<string, unknown>,
): Promise<{ text: string; error: boolean }> => {
  const run = runs.find((candidate) => candidate.sessionId === sessionId);
  const definition = (run?.options.hubTools?.tools ?? []).find(
    (candidate: HubToolDefinition) => candidate.name === 'propose_notes_cleanup',
  );
  if (definition === undefined) throw new Error('the run has no propose_notes_cleanup');
  const result = (await definition.handler(input, {
    signal: new AbortController().signal,
  })) as ToolText;
  return {
    text: result.content.map((part) => part.text).join('\n'),
    error: result.isError === true,
  };
};

interface Scene {
  agentId: number;
  sessionId: string;
  own: Array<number>;
  shared: number;
}

// A started cleanup of a new agent with three own always-on notes and one note the peer shares with
// every agent.
const scene = async (): Promise<Scene> => {
  const agentId = await newCleanupAgent();
  const own = [
    await seedNote({ agentId, headerTokens: 50 }),
    await seedNote({ agentId, headerTokens: 30 }),
    await seedNote({ agentId, trigger: 'RELEVANCE', projectId: null }),
  ];
  const shared = await seedNote({ agentId: peer, share: 'all', headerTokens: 20 });
  const started = await startCleanup(agentId);
  expect(started.status).toBe(200);
  return { agentId, sessionId: started.json.sessionId, own, shared };
};

const reason = 'Stale since the move.';

describe('starting a cleanup', () => {
  // Medium tier. Bug caught: a start that makes a second session for one agent and project, hands
  // the agent a task that lets it change notes, or serves the proposal tool to ordinary sessions.
  test('starts the cleanup session with the hub task and returns the running one on a second start', async () => {
    const agentId = await newCleanupAgent();
    const first = await startCleanup(agentId);
    expect(first.status).toBe(200);
    expect(first.json.alreadyRunning).toBe(false);
    const run = runs.find((candidate) => candidate.sessionId === first.json.sessionId);
    expect(run?.prompt).toContain('Nothing changes until the owner approves');
    expect(run?.prompt).not.toContain('Library');
    expect(run?.options.hubTools?.names).toContain('mcp__hub__propose_notes_cleanup');

    const [second, third] = await Promise.all([startCleanup(agentId), startCleanup(agentId)]);
    for (const again of [second, third]) {
      expect(again.json).toEqual({
        sessionId: first.json.sessionId,
        cleanupId: first.json.cleanupId,
        alreadyRunning: true,
      });
    }
    expect(runs.filter((candidate) => candidate.sessionId === first.json.sessionId)).toHaveLength(
      1,
    );

    // another user's agent cannot be started on
    const foreign = await h.api(user, 'POST', '/api/v1/note-cleanups/start', {
      agentId: strangerAgent,
      projectId: project,
    });
    expect(foreign.status).toBe(404);
  });

  // Medium tier. Bug caught (shipped, b3036e2): a second start that waited on a first start's
  // launch which then failed answered alreadyRunning with a session that never existed; it must
  // fail with the launch, and the abandoned cleanup must leave no row. The launch is held at the
  // user's Claude account read (a lock on that table) until the second start is waiting; the user
  // has no account, so the launch then fails.
  test('a second start that waited on a launch that fails fails with it and answers no session', async () => {
    const { sequelize } = await import('../database/models');
    const { default: NoteCleanup } = await import('../database/models/NoteCleanup');
    const lonely = await h.newUser();
    const lonelyProject = await h.newProject(lonely, 'Lonely');
    const lonelyAgent = await h.newAgent(lonely, {
      name: 'Lonely cleaner',
      projectIds: [lonelyProject],
    });
    const rows = async (): Promise<number> =>
      NoteCleanup.count({ where: { agentId: lonelyAgent } });
    const lock = await sequelize.transaction();
    let first: Promise<Json>;
    let second: Promise<Json>;
    try {
      await sequelize.query('LOCK TABLE accounts IN ACCESS EXCLUSIVE MODE', { transaction: lock });
      first = startCleanup(lonelyAgent, lonely, lonelyProject);
      while ((await rows()) === 0) await Bun.sleep(5);
      second = startCleanup(lonelyAgent, lonely, lonelyProject);
      await Bun.sleep(100);
    } finally {
      await lock.commit();
    }
    const [launched, waited] = await Promise.all([first, second]);
    expect(launched.status).toBeGreaterThanOrEqual(400);
    expect(waited.status).toBeGreaterThanOrEqual(400);
    expect(waited.json.sessionId).toBeUndefined();
    expect(await rows()).toBe(0);
  });
});

describe('propose_notes_cleanup', () => {
  // Medium tier. Bug caught: a proposal that changes a note before the owner approves (exit test
  // 5), or that is not stored as the owner's one Inbox item with the versions it was made on.
  test('writes the proposal and changes no note', async () => {
    const { agentId, sessionId, own, shared } = await scene();
    const before = await Promise.all([...own, shared].map(noteRow));
    const result = await proposeIn(sessionId, {
      summary: 'Fewer always-on notes',
      changes: [
        { kind: 'archive', noteId: shared, reason },
        { kind: 'narrow', noteId: own[2], toThisProject: true, reason },
        {
          kind: 'merge',
          noteIds: [own[0], own[1]],
          title: 'Merged topics',
          readWhen: 'Read when working on either topic',
          body: 'Both topics in one note.',
          mustNeverBeMissed: false,
          appliesTo: 'this-project',
          whoElseActs: 'only-me',
          reason,
        },
      ],
    });
    expect(result.error).toBe(false);
    expect(result.text).toContain('No note has changed');
    expect(await Promise.all([...own, shared].map(noteRow))).toEqual(before);

    const list = await h.api(user, 'GET', '/api/v1/note-cleanups');
    const [item, ...more] = list.json.filter((entry: Json) => entry.agentId === agentId);
    expect(more).toEqual([]);
    expect(item.status).toBe('open');
    expect(item.agentId).toBe(agentId);
    expect(item.changes.map((change: Json) => change.kind)).toEqual(['archive', 'narrow', 'merge']);
    expect(item.versions[String(shared)]).toBe(1);
    expect(item.notes.map((note: Json) => note.id).sort()).toEqual([...own, shared].sort());
    // merged relevance note adds nothing, the archived shared note's 20 and the merged 80 come off
    expect(item.budget.before).toBe(100);
    expect(item.budget.after).toBe(0);
    expect(item.staleNoteIds).toEqual([]);
  });

  // High tier (authorization). Bug caught: a proposal listing a note the agent cannot see (another
  // agent's private note, another project's, another user's, a missing one), or one agent-supplied
  // identity (agentId, userId, projectId in the input) steering whose notes are read.
  test('refuses notes outside the audience and takes its identity from the session', async () => {
    const { agentId, sessionId, own, shared } = await scene();
    const peersPrivate = await seedNote({ agentId: peer });
    const otherProjectNote = await seedNote({ agentId, projectId: otherProject });
    const strangers = await seedNote({
      agentId: strangerAgent,
      owner: stranger,
      share: 'all',
      projectId: null,
    });
    for (const noteId of [peersPrivate, otherProjectNote, strangers, 999_999_999]) {
      const refused = await proposeIn(sessionId, {
        changes: [{ kind: 'archive', noteId, reason }],
      });
      expect(refused.error).toBe(true);
      expect(refused.text).toContain(`Note ${noteId} is not one of the notes you can see`);
    }
    // narrowing must narrow; a merge of one note, a note in two changes, text over its caps
    const refusals: Array<[Array<Record<string, unknown>>, string]> = [
      [[{ kind: 'narrow', noteId: own[0], toRelevance: false, reason }], 'name what to narrow'],
      [[{ kind: 'narrow', noteId: own[2], toRelevance: true, reason }], 'relevance note already'],
      [
        [
          { kind: 'archive', noteId: own[0], reason },
          { kind: 'archive', noteId: own[0], reason },
        ],
        'already in another change',
      ],
      [
        [
          {
            kind: 'merge',
            noteIds: [own[0], own[1]],
            title: 'Merged',
            readWhen: 'Applies to topics',
            body: 'x',
            mustNeverBeMissed: false,
            appliesTo: 'this-project',
            whoElseActs: 'only-me',
            reason,
          },
        ],
        'Read when',
      ],
    ];
    for (const [changes, message] of refusals) {
      const refused = await proposeIn(sessionId, { changes });
      expect(refused.error).toBe(true);
      expect(refused.text).toContain(message);
    }
    const open = (await h.api(user, 'GET', '/api/v1/note-cleanups')).json;
    expect(open.filter((entry: Json) => entry.agentId === agentId)).toEqual([]);

    // identity fields in the input change nothing: the proposal is the session's agent's and user's
    const accepted = await proposeIn(sessionId, {
      agentId: peer,
      userId: stranger,
      projectId: otherProject,
      changes: [{ kind: 'archive', noteId: shared, reason }],
    });
    expect(accepted.error).toBe(false);
    const { default: NoteCleanup } = await import('../database/models/NoteCleanup');
    const stored = await NoteCleanup.findOne({ where: { sessionId } });
    expect(stored?.agentId).toBe(agentId);
    expect(stored?.userId).toBe(user);
    expect(stored?.projectId).toBe(project);
  });

  // High tier (authorization). Bug caught: the proposal tool answering in a session that is not a
  // cleanup session, and an agent in a cleanup session creating, changing or deleting notes with
  // create_note, update_note or delete_note before the owner approves its proposal.
  test('is refused outside a cleanup session, and the note write tools are refused inside one', async () => {
    const { sessionId, own, agentId } = await scene();
    const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
    const { default: Session } = await import('../database/models/Session');
    const ordinaryAgent = await newCleanupAgent();
    const ordinaryId = crypto.randomUUID();
    await Session.create({
      id: ordinaryId,
      accountId: await h.newAccount(user),
      userId: user,
      agentId: ordinaryAgent,
      projectId: project,
      noProject: false,
    });
    const limits = { toolTimeoutMs: 10_000, waitMs: 7_000 };
    const ops = opsMadeElsewhere(
      { userId: user, sessionId: ordinaryId, agentId: ordinaryAgent },
      limits,
      () => undefined,
      () => undefined,
    );
    await expect(
      ops.notesCleanupPropose({ changes: [{ kind: 'archive', noteId: own[0] ?? 0, reason }] }),
    ).rejects.toThrow('only available in a notes cleanup session');

    const run = runs.find((candidate) => candidate.sessionId === sessionId);
    const { default: Note } = await import('../database/models/Note');
    const noteCountBefore = await Note.count({ where: { agentId } });
    const before = await noteRow(own[0] ?? 0);
    const writes: Array<[string, Record<string, unknown>]> = [
      ['delete_note', { noteId: own[0] }],
      [
        'create_note',
        {
          title: 'Made in a cleanup session',
          body: 'Should never be stored.',
          readWhen: 'Read when testing',
          neededBy: 'agents',
          howLongTrue: 'lasting',
          appliesTo: 'this-project',
          whoElseActs: 'only-me',
          mustNeverBeMissed: false,
        },
      ],
      ['update_note', { noteId: own[0], version: before.version, title: 'Changed in cleanup' }],
    ];
    for (const [name, input] of writes) {
      const tool = (run?.options.hubTools?.tools ?? []).find(
        (candidate: HubToolDefinition) => candidate.name === name,
      );
      const result = (await tool?.handler(input, {
        signal: new AbortController().signal,
      })) as ToolText;
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('notes cleanup session');
    }
    expect(await Note.count({ where: { agentId } })).toBe(noteCountBefore);
    expect(await noteRow(own[0] ?? 0)).toEqual(before);
  });

  // Medium tier. Bug caught (shipped, 539730b): a session whose proposal was decided proposes
  // again while the owner has started another cleanup for the same agent and project; the unique
  // index's failure reached the agent as a generic error. It must be the named conflict, with
  // nothing stored.
  test('a re-proposal from a decided session while another cleanup runs is a conflict and stores nothing', async () => {
    const { default: NoteCleanup } = await import('../database/models/NoteCleanup');
    const made = await scene();
    const changes = [{ kind: 'archive', noteId: made.shared, reason }];
    expect((await proposeIn(made.sessionId, { changes })).error).toBe(false);
    const [item] = (await h.api(user, 'GET', '/api/v1/note-cleanups')).json.filter(
      (entry: Json) => entry.agentId === made.agentId,
    );
    expect((await h.api(user, 'POST', `/api/v1/note-cleanups/${item.id}/reject`)).status).toBe(200);
    const another = await startCleanup(made.agentId);
    expect(another.json.alreadyRunning).toBe(false);

    const again = await proposeIn(made.sessionId, { changes });
    expect(again.error).toBe(true);
    expect(again.text).toContain('already running');
    const stored = await NoteCleanup.findAll({ where: { agentId: made.agentId }, order: ['id'] });
    expect(stored.map((row) => [row.sessionId, row.status])).toEqual([
      [made.sessionId, 'rejected'],
      [another.json.sessionId, 'started'],
    ]);
  });
});

describe('approving a cleanup', () => {
  const proposal = (scene: Scene): Record<string, unknown> => ({
    changes: [
      { kind: 'archive', noteId: scene.shared, reason },
      { kind: 'narrow', noteId: scene.own[2], toThisProject: true, reason },
      {
        kind: 'merge',
        noteIds: [scene.own[0], scene.own[1]],
        title: 'Merged topics',
        readWhen: 'Read when working on either topic',
        body: 'Both topics in one note.',
        mustNeverBeMissed: true,
        appliesTo: 'this-project',
        whoElseActs: 'only-me',
        reason,
      },
    ],
  });

  // Medium tier. Bug caught: an approval that applies only some changes, writes the merged note
  // under the wrong agent, loses its measured counts, or leaves the proposal open.
  test('applies every change in one transaction', async () => {
    const made = await scene();
    expect((await proposeIn(made.sessionId, proposal(made))).error).toBe(false);
    const [item] = (await h.api(user, 'GET', '/api/v1/note-cleanups')).json.filter(
      (entry: Json) => entry.agentId === made.agentId,
    );
    const approved = await h.api(user, 'POST', `/api/v1/note-cleanups/${item.id}/approve`, {
      proposedAt: item.proposedAt,
    });
    expect(approved.status).toBe(200);
    expect(approved.json.status).toBe('approved');
    const merge = approved.json.changes.find((change: Json) => change.kind === 'merge');
    const merged = await noteRow(merge.createdNoteId);
    expect(merged).toMatchObject({
      agentId: made.agentId,
      title: 'Merged topics',
      trigger: 'ALWAYS',
      share: 'none',
      projectIds: [project],
      archivedAt: null,
    });
    expect(merged.headerTokens).toBe(merge.headerTokens);
    for (const id of [made.shared, made.own[0] ?? 0, made.own[1] ?? 0]) {
      expect((await noteRow(id)).archivedAt).not.toBeNull();
    }
    const narrowed = await noteRow(made.own[2] ?? 0);
    expect(narrowed.projectIds).toEqual([project]);
    expect(narrowed.archivedAt).toBeNull();
    // a second approval is refused: the proposal was decided
    const again = await h.api(user, 'POST', `/api/v1/note-cleanups/${item.id}/approve`, {
      proposedAt: item.proposedAt,
    });
    expect(again.status).toBe(409);
  });

  // High tier (authorization). Bug caught: the agent swaps its open proposal in place after the
  // owner read it, and the owner's approval of the id applies changes they were never shown, also
  // when the swap lands in the same millisecond, which left `proposedAt` unchanged.
  test('refuses an approval of a proposal the agent replaced since the owner read it', async () => {
    const made = await scene();
    // the clock stands still across the replacement: only a proposedAt that moves anyway refuses
    setSystemTime(new Date('2026-11-12T04:00:00.000Z'));
    let read: Json;
    try {
      expect(
        (
          await proposeIn(made.sessionId, {
            changes: [{ kind: 'archive', noteId: made.own[0] ?? 0, reason }],
          })
        ).error,
      ).toBe(false);
      [read] = (await h.api(user, 'GET', '/api/v1/note-cleanups')).json.filter(
        (entry: Json) => entry.agentId === made.agentId,
      );
      expect((await proposeIn(made.sessionId, proposal(made))).error).toBe(false);
    } finally {
      setSystemTime();
    }
    const before = await Promise.all([made.shared, ...made.own].map(noteRow));

    const refused = await h.api(user, 'POST', `/api/v1/note-cleanups/${read.id}/approve`, {
      proposedAt: read.proposedAt,
    });
    expect(refused.status).toBe(409);
    expect(refused.json.current.status).toBe('open');
    expect(refused.json.current.changes.map((change: Json) => change.kind)).toEqual([
      'archive',
      'narrow',
      'merge',
    ]);
    expect(await Promise.all([made.shared, ...made.own].map(noteRow))).toEqual(before);
    // no proposedAt at all is refused before anything is read
    expect((await h.api(user, 'POST', `/api/v1/note-cleanups/${read.id}/approve`)).status).toBe(
      400,
    );
  });

  // High tier (data integrity). Bug caught: an approval that applies the changes whose notes are
  // unchanged and skips the rest, or applies over a note the owner or another agent edited since.
  test('after one touched note changed answers 409 naming it and changes nothing', async () => {
    const made = await scene();
    expect((await proposeIn(made.sessionId, proposal(made))).error).toBe(false);
    const [item] = (await h.api(user, 'GET', '/api/v1/note-cleanups')).json.filter(
      (entry: Json) => entry.agentId === made.agentId,
    );
    const { updateNote } = await import('../modules/notes/notes');
    const touched = await noteRow(made.own[1] ?? 0);
    const edited = await updateNote(
      user,
      touched.id,
      {
        version: touched.version,
        title: touched.title,
        readWhen: touched.readWhen,
        body: 'Edited by the owner meanwhile.',
        trigger: 'ALWAYS',
      },
      { kind: 'owner' },
    );
    expect(edited.ok).toBe(true);
    const before = await Promise.all(
      [made.shared, ...made.own].map(async (id) => (await noteRow(id)) as Json),
    );

    const stale = (await h.api(user, 'GET', `/api/v1/note-cleanups/${item.id}`)).json;
    expect(stale.staleNoteIds).toEqual([made.own[1]]);
    const refused = await h.api(user, 'POST', `/api/v1/note-cleanups/${item.id}/approve`, {
      proposedAt: item.proposedAt,
    });
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain(`note ${made.own[1]}`);
    expect(refused.json.current.status).toBe('refused');
    expect(await Promise.all([made.shared, ...made.own].map(noteRow))).toEqual(before);
    const { default: Note } = await import('../database/models/Note');
    expect(await Note.count({ where: { agentId: made.agentId, title: 'Merged topics' } })).toBe(0);
  });
});

describe('rejecting a cleanup', () => {
  // Medium tier. Bug caught: a reject that changes notes, or that does not tell the client which
  // session to open.
  test('marks the proposal rejected and returns the cleanup session id', async () => {
    const made = await scene();
    expect(
      (
        await proposeIn(made.sessionId, {
          changes: [{ kind: 'archive', noteId: made.shared, reason }],
        })
      ).error,
    ).toBe(false);
    const [item] = (await h.api(user, 'GET', '/api/v1/note-cleanups')).json.filter(
      (entry: Json) => entry.agentId === made.agentId,
    );

    // High tier (authorization): another user sees, decides and lists nothing of it
    for (const [method, path] of [
      ['GET', `/api/v1/note-cleanups/${item.id}`],
      ['POST', `/api/v1/note-cleanups/${item.id}/approve`],
      ['POST', `/api/v1/note-cleanups/${item.id}/reject`],
    ] as const) {
      // the approve body is the owner's own, so the 404 is the ownership check's, not a 400
      expect(
        (
          await h.api(
            stranger,
            method,
            path,
            method === 'GET' ? undefined : { proposedAt: item.proposedAt },
          )
        ).status,
      ).toBe(404);
    }
    expect((await h.api(stranger, 'GET', '/api/v1/note-cleanups')).json).toEqual([]);
    expect((await startCleanup(made.agentId, stranger, strangerProject)).status).toBe(404);

    const rejected = await h.api(user, 'POST', `/api/v1/note-cleanups/${item.id}/reject`);
    expect(rejected.status).toBe(200);
    expect(rejected.json.status).toBe('rejected');
    expect(rejected.json.sessionId).toBe(made.sessionId);
    expect((await noteRow(made.shared)).archivedAt).toBeNull();
    // the decided cleanup no longer blocks a new start: a fresh session
    const again = await startCleanup(made.agentId);
    expect(again.json.alreadyRunning).toBe(false);
    expect(again.json.sessionId).not.toBe(made.sessionId);
  });
});
