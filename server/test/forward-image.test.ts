import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import * as v from 'valibot';
import { SessionImageListSchema } from '../../shared/validation/SessionImage';
import type { SessionImage } from '../../shared/validation/SessionImage';
import { TranscriptSchema } from '../../shared/validation/Transcript';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness, SocketClient } from './harness';
import {
  dispatched,
  release,
  runs,
  settleRuns,
  stubRunner,
  textOf,
  toolsOf,
  until,
} from './turnStub';
import type { Run } from './turnStub';

/*
 * forward_image (card #517) through the real hub: the app, the database, dispatch, the hub tools
 * and the media listener, with only the agent runner replaced by a stub that does what the CLI
 * does with what it is given: it takes the hub's own turn input (claude/turnInput.ts, with the
 * image linking execute.ts pushes through) and stores each message it reads in the session's
 * transcript store, as the CLI does, so a reload (the chat API) shows it. No real agent runs.
 *
 * The chain under test is the owner's Root, which dispatches Lead, which dispatches Asker: the
 * asker is two levels down, so "dispatcher" and "owner" are different sessions.
 *
 * Medium tier (a hub tool's flow across sessions) with High-tier edges (who sees whose image, and
 * data that must survive its sender); the unit-level refusals are hub-tools.test.ts's. Each test
 * is one scenario over the whole path, since a break in any hop (copy, claim, delivery, link,
 * transcript, turn input, live event) loses the image for the receiver.
 */

let h: Harness;
let mediaUrl: string;
let closeMedia: () => Promise<void>;
const sockets: Array<SocketClient> = [];

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
  const { startMediaListener } = await import('../modules/images/media');
  const media = await startMediaListener(0);
  mediaUrl = `http://127.0.0.1:${media.port}/api/v1/media`;
  closeMedia = media.close;
});

afterAll(async () => {
  await closeMedia();
  await h.stop();
});

afterEach(async () => {
  await settleRuns();
  const open = sockets.splice(0);
  await Promise.all(open.map(async (socket) => socket.close()));
});

// A real 1x1 PNG: share_image decodes what it stores.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);

interface Chain {
  user: number;
  root: Run;
  lead: Run;
  asker: Run;
}

// A user with Root (started by the owner), Lead and Asker, each dispatching the next. `tag` makes
// the gate names of a test its own: a run is found by its text.
const chainOf = async (tag: string): Promise<Chain> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  const dispatcherTools = ['Read', 'mcp__hub__dispatch_agent', 'mcp__hub__wait_for_agents'];
  const [rootAgent, leadAgent, askerAgent] = await Promise.all([
    h.newAgent(user, { name: 'Root', tools: dispatcherTools, projectIds: [project] }),
    h.newAgent(user, { name: 'Lead', tools: dispatcherTools, projectIds: [project] }),
    h.newAgent(user, { name: 'Asker', tools: ['Read'], projectIds: [project] }),
  ]);
  const seats = await Promise.all(
    [rootAgent, leadAgent, askerAgent].map(async (a) => h.newSeat(user, a)),
  );
  await h.newLine(user, seats[1] ?? 0, seats[2] ?? 0, 'delegate');
  await h.newLine(user, seats[0] ?? 0, seats[1] ?? 0, 'delegate');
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
  return { user, root, lead, asker };
};

// The asker shares a file with share_image, as an agent does, and answers its image id.
const shareFrom = async (asker: Run, name: string): Promise<{ id: string; bytes: Buffer }> => {
  const folder = asker.options.cwd;
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, name), ONE_PIXEL_PNG);
  const shared = await toolsOf(asker)('share_image', { path: name });
  const id = /imageId: (\S+)/.exec(textOf(shared))?.[1];
  if (id === undefined) throw new Error(`not shared: ${textOf(shared)}`);
  return { id, bytes: ONE_PIXEL_PNG };
};

const forward = async (
  asker: Run,
  imageId: string,
  to: 'dispatcher' | 'owner',
): Promise<{ text: string; copyId: string }> => {
  const answer = await toolsOf(asker)('forward_image', { imageId, to });
  expect(answer.isError).toBeUndefined();
  const copyId = /image (\S+) there/.exec(textOf(answer))?.[1];
  if (copyId === undefined) throw new Error(`not forwarded: ${textOf(answer)}`);
  return { text: textOf(answer), copyId };
};

const transcriptOf = async (user: number, sessionId: string) => {
  const answer = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/messages`);
  expect(answer.status).toBe(200);
  return v.parse(TranscriptSchema, answer.json).messages;
};

// The transcript's messages that carry a forwarded image.
const forwardsIn = async (user: number, sessionId: string) =>
  (await transcriptOf(user, sessionId)).flatMap((entry) =>
    entry.type === 'message' && entry.images?.some((image) => image.source === 'forward')
      ? [entry]
      : [],
  );

const mediaBytes = async (
  user: number,
  imageId: string,
): Promise<{ status: number; body: Buffer }> => {
  const answer = await fetch(`${mediaUrl}/images/${imageId}`, {
    headers: { 'x-test-user': String(user), origin: TEST_ORIGIN },
  });
  return { status: answer.status, body: Buffer.from(await answer.arrayBuffer()) };
};

const follow = async (user: number, sessionIds: Array<string>): Promise<SocketClient> => {
  const socket = h.connect(user);
  sockets.push(socket);
  await socket.opened;
  socket.send({ type: 'subscribe', sessionIds });
  await socket.next((message) => message.type === 'subscribed');
  return socket;
};

const finish = async (tag: string, run: Run): Promise<void> => {
  release(tag);
  await until(() => (run.finished ? true : undefined));
};

describe('forward_image from a sub-agent two levels down', () => {
  // Medium tier (an endpoint's flow across sessions) with the High-tier edge of who may see an
  // image. Bug caught, one each: "owner" delivered to the dispatcher (or the reverse); the hub
  // message not naming the sending agent and its session; the image not attached to the hub
  // message in the receiver's reload (it would show as a bare message, or as an image of nobody);
  // the copy stored as an owner upload (source user, no sender recorded); the image API refusing
  // the owner the receiver's copy, or serving other bytes.
  test('lands in the dispatcher’s and the owner’s chat as a tagged hub message with the image under it', async () => {
    const { user, root, lead, asker } = await chainOf('fi1');
    const shared = await shareFrom(asker, 'shot.png');
    const toLead = await forward(asker, shared.id, 'dispatcher');
    const toRoot = await forward(asker, shared.id, 'owner');

    for (const [target, copyId] of [
      [lead, toLead.copyId],
      [root, toRoot.copyId],
    ] as const) {
      const [message, ...others] = await forwardsIn(user, target.sessionId);
      expect(others).toEqual([]);
      expect(message).toMatchObject({
        role: 'user',
        fromHub: true,
        from: { kind: 'session', sessionId: asker.sessionId },
      });
      expect(message?.text).toContain(
        `The agent Asker (session ${asker.sessionId}) forwarded you an image`,
      );
      const [image] = message?.images ?? [];
      expect(message?.images).toHaveLength(1);
      expect(image).toMatchObject({
        id: copyId,
        source: 'forward',
        sessionId: target.sessionId,
        forwardedFromImageId: shared.id,
        forwardedBySessionId: asker.sessionId,
        forwardedByAgentName: 'Asker',
      });
      expect(image?.messageId).not.toBeNull();

      // the owner reads it through the image API, the bytes the sender shared
      const served = await mediaBytes(user, copyId);
      expect(served.status).toBe(200);
      expect(served.body.equals(shared.bytes)).toBe(true);
      const listed = v.parse(
        SessionImageListSchema,
        (await h.api(user, 'GET', `/api/v1/sessions/${target.sessionId}/images`)).json,
      );
      expect(listed.images.map((listedImage) => listedImage.id)).toEqual([copyId]);
    }
    // each target got its own copy and the other session none: "owner" is not "dispatcher"
    expect(toLead.copyId).not.toBe(toRoot.copyId);
    expect(await forwardsIn(user, asker.sessionId)).toEqual([]);

    // another user sees neither the chat's image nor its bytes
    const stranger = await h.newUser();
    expect((await mediaBytes(stranger, toRoot.copyId)).status).toBe(404);
  });

  // High tier (data integrity: the tag is the only record of who sent it). Bug caught: the tag
  // kept as a link to the sender's session (it vanishes, or the copy with it, when that session is
  // deleted), or the copy deleted with the sender's images.
  test('still shows the sender’s tag and the image after the sender’s session is deleted', async () => {
    const { user, lead, asker } = await chainOf('fi2');
    const shared = await shareFrom(asker, 'shot.png');
    const sent = await forward(asker, shared.id, 'dispatcher');
    const [before] = await forwardsIn(user, lead.sessionId);
    expect(before?.images?.[0]?.id).toBe(sent.copyId);

    release('fi2-a');
    await until(() => (asker.finished ? true : undefined));
    const { default: Session } = await import('../database/models/Session');
    expect(await Session.destroy({ where: { id: asker.sessionId, userId: user } })).toBe(1);

    const [after] = await forwardsIn(user, lead.sessionId);
    expect(after).toBeDefined();
    expect(after?.text).toContain(
      `The agent Asker (session ${asker.sessionId}) forwarded you an image`,
    );
    expect(after?.images?.[0]).toMatchObject({
      id: sent.copyId,
      source: 'forward',
      forwardedBySessionId: asker.sessionId,
      forwardedByAgentName: 'Asker',
    });
    expect((await mediaBytes(user, sent.copyId)).body.equals(shared.bytes)).toBe(true);
  });
});

describe('what the receiving agent and a watching client are given', () => {
  // The image block of the turn input, for a receiver in each state: running (the message goes into
  // its turn) and idle (the message starts the next turn).
  // The text of a turn-input message, whichever form its content takes.
  const wordsOf = (message: SDKUserMessage): string =>
    typeof message.message.content === 'string'
      ? message.message.content
      : message.message.content.map((block) => ('text' in block ? block.text : '')).join('');

  // The receiver's state once the forward happens: a running run holds its gate, an idle one has
  // finished its turn.
  const states = [
    ['running', false],
    ['idle', true],
  ] as const;

  // Medium tier. Bug caught: the forwarded image missing from the receiver's turn input (the
  // agent is told of an image it cannot see), in either path: sent into the running turn, or
  // carried by the turn the message starts; the image block not carrying the shared bytes and
  // type; the image after the message's text (the CLI's own order for an upload is image first).
  test.each(states)(
    'hands the %s receiver the image as an image block in its turn input',
    async (state, idle) => {
      const { lead, asker } = await chainOf(`fi3${state}`);
      const shared = await shareFrom(asker, 'shot.png');
      if (idle) await finish(`fi3${state}-l`, lead);
      const before = runs.length;
      const sent = await forward(asker, shared.id, 'dispatcher');

      // idle: a new turn of the lead's session starts, its first message the forward; running: the
      // forward is pushed into the lead's own turn after its opening message
      const turn = idle
        ? await until(() => runs.slice(before).find((run) => run.sessionId === lead.sessionId))
        : lead;
      // the message is found by its words: it is the one the receiver is told of the image in
      const message = await until(() =>
        turn.taken.find((taken) => wordsOf(taken).includes(`image ${sent.copyId}`)),
      );
      // image first, then the hub's ids block (claude/turnInput.ts idBlock), then the message's words
      const idsBlock = `<attachments>\nimage id="${sent.copyId}"\n</attachments>`;
      expect(message.message.content).toEqual([
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: shared.bytes.toString('base64'),
          },
        },
        { type: 'text', text: idsBlock },
        { type: 'text', text: wordsOf(message).slice(idsBlock.length) },
      ]);
      expect(idle ? turn.taken : turn.taken.slice(1)).toContain(message);
    },
  );

  // High tier (a client keyed on ids: the viewer pairs an image to its message by messageId). Bug
  // caught: imageAdded never sent to the target's subscribers, or sent to those of the sender's
  // session; its messageId not the id of the hub message the client is given (messageDelivered),
  // so the live chat shows the image under nothing until the next reload.
  test.each(states)(
    'tells a follower of the %s receiver the image under the id of the delivered message',
    async (state, idle) => {
      const { user, root, lead, asker } = await chainOf(`fi4${state}`);
      const shared = await shareFrom(asker, 'shot.png');
      if (idle) await finish(`fi4${state}-l`, lead);
      const follower = await follow(user, [root.sessionId, lead.sessionId, asker.sessionId]);
      const sent = await forward(asker, shared.id, 'dispatcher');

      const delivered = await follower.next(
        (message) =>
          message.type === 'messageDelivered' &&
          typeof message.text === 'string' &&
          message.text.includes('forwarded you an image'),
      );
      const added = await follower.next((message) => message.type === 'imageAdded');
      expect(added.sessionId).toBe(lead.sessionId);
      const image = added.image as SessionImage;
      expect(image).toMatchObject({
        id: sent.copyId,
        source: 'forward',
        forwardedBySessionId: asker.sessionId,
        forwardedByAgentName: 'Asker',
      });
      expect(image.messageId).toBe(delivered.id);
      expect(delivered.sessionId).toBe(lead.sessionId);
      expect(delivered.text).toContain(
        `The agent Asker (session ${asker.sessionId}) forwarded you`,
      );
      expect(delivered.from).toEqual({ kind: 'session', sessionId: asker.sessionId });
      // and the reload agrees with the live id
      const [message] = await forwardsIn(user, lead.sessionId);
      expect(message?.images?.[0]?.messageId).toBe(image.messageId);
      // nothing of it reached the owner's chat or the sender's own session
      expect(
        follower.received.filter(
          (message) => message.type === 'imageAdded' && message.sessionId !== lead.sessionId,
        ),
      ).toEqual([]);
    },
  );
});
