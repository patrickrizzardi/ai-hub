import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { unwrapNote } from '../modules/notes/errors';

/*
 * read_runbook follows the runbooks a session receives (org/reach.ts grantedHubTools): an agent
 * with no read_runbook tick is served the tool exactly when a runbook reaches the session, by a
 * role, by hand or from the session's project. High tier (authorization: which session may read
 * the owner's runbook texts), through a real database. Bug caught: a session shown runbook names
 * it cannot open (the tool missing), or an agent with no runbook (or only an excluded one) handed a library read it was
 * never given, or the per-call check (hubGrant.ts stillGranted) refusing the tool the session was
 * served because it ignores the session's project.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const readRunbook = 'mcp__hub__read_runbook';

const world = async (): Promise<{
  user: number;
  project: number;
  otherProject: number;
  viaRole: number;
  byHand: number;
  inProject: number;
  bare: number;
  excluded: number;
}> => {
  const user = await h.newUser();
  const project = await h.newProject(user, 'Here');
  const otherProject = await h.newProject(user, 'There');
  const role = await h.newRole(user, 'Dev');
  const book = async (name: string, extra: { roleIds?: Array<number>; projectId?: number } = {}) =>
    h.newRunbook(user, { name, description: `How ${name}`, content: `Body of ${name}`, ...extra });
  await book('Role book', { roleIds: [role] });
  const handBook = await book('Hand book');
  await book('Here book', { projectId: project });
  const excludedRole = await h.newRole(user, 'Muted');
  const excludedBook = await book('Excluded book', { roleIds: [excludedRole] });
  const agentOf = async (
    name: string,
    extra: { roleIds?: Array<number>; runbookIds?: Array<number> },
  ) => h.newAgent(user, { name, tools: [], ...extra });
  const excluded = await agentOf('Excluded', { roleIds: [excludedRole] });
  const { default: AgentRunbookExclusion } =
    await import('../database/models/AgentRunbookExclusion');
  await AgentRunbookExclusion.create({ agentId: excluded, runbookId: excludedBook, userId: user });
  return {
    excluded,
    user,
    project,
    otherProject,
    viaRole: await agentOf('Via role', { roleIds: [role] }),
    byHand: await agentOf('By hand', { runbookIds: [handBook] }),
    inProject: await agentOf('In project', {}),
    bare: await agentOf('Bare', {}),
  };
};

// the hub tools a session of the agent in the project is served, as dispatch.ts builds them
const served = async (
  user: number,
  agentId: number,
  projectId: number | null,
): Promise<Array<string>> => {
  const { readLibrary, sessionGranted } = await import('../modules/sessions/libraryDelivery');
  const agent = (await h.api(user, 'GET', `/api/v1/agents/${agentId}`)).json;
  const library = unwrapNote(await readLibrary(agent, user, 'work', projectId));
  return unwrapNote(
    await sessionGranted(library.granted, {
      userId: user,
      sessionId: crypto.randomUUID(),
      agentId,
      consult: false,
    }),
  );
};

describe('read_runbook is granted by receiving a runbook', () => {
  test('a session gets the tool by a role, by hand or from its project, and otherwise does not', async () => {
    const w = await world();
    expect(await served(w.user, w.viaRole, null)).toContain(readRunbook);
    expect(await served(w.user, w.byHand, null)).toContain(readRunbook);
    expect(await served(w.user, w.inProject, w.project)).toContain(readRunbook);
    // no runbook reaches these sessions
    expect(await served(w.user, w.bare, null)).not.toContain(readRunbook);
    expect(await served(w.user, w.bare, w.otherProject)).not.toContain(readRunbook);
    expect(await served(w.user, w.inProject, null)).not.toContain(readRunbook);
    // the only runbook the agent's role brings is one the owner excluded for it
    expect(await served(w.user, w.excluded, null)).not.toContain(readRunbook);
  });

  test('the per-call check accepts it for the session whose project brings the runbook', async () => {
    const w = await world();
    const { default: Session } = await import('../database/models/Session');
    const { stillGranted } = await import('../modules/sessions/hubGrant');
    const accountId = await h.newAccount(w.user);
    const sessionIn = async (projectId: number | null): Promise<string> =>
      (
        await Session.create({
          id: crypto.randomUUID(),
          accountId,
          userId: w.user,
          agentId: w.inProject,
          projectId,
          title: 'Session',
          lineContext: [],
          grantedHubTools: [],
          mode: 'work',
        })
      ).id;
    const caller = async (projectId: number | null) => ({
      userId: w.user,
      agentId: w.inProject,
      sessionId: await sessionIn(projectId),
    });
    await stillGranted(await caller(w.project), readRunbook);
    expect(stillGranted(await caller(null), readRunbook)).rejects.toThrow(/no longer available/);
  });
});
