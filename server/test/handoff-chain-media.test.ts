import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { SessionFile } from '../../shared/validation/SessionFile';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The images and files a session lists (GET /sessions/:id/images and /files), through the real app
 * and a real database, once a hand-off links sessions (modules/sessions/handOffChain.ts
 * sessionsInHandOffChain). Medium tier, one flow.
 */

let h: Harness;
let mediaUrl: string;
let closeMedia: () => Promise<void>;

beforeAll(async () => {
  h = await startHarness();
  const { startMediaListener } = await import('../modules/images/media');
  const media = await startMediaListener(0);
  mediaUrl = `http://127.0.0.1:${media.port}/api/v1/media`;
  closeMedia = media.close;
});

afterAll(async () => {
  await closeMedia();
  await h.stop();
});

describe('images and files across a hand-off chain', () => {
  // Bug caught: a successor's Images list and Files list showing only its own session's items, so
  // what the owner sent before a hand-off is out of reach; the walk also leaking a lead's
  // sub-agent's items, an unrelated session's, or another user's; the Files list leaving out the
  // files an agent shared (videos), or listing an agent's file inside a message or an upload the
  // owner has not sent.
  test('list every session of the chain at any depth, never a sub-agent, a stranger or another user', async () => {
    const [{ default: Session }, { sequelize }] = await Promise.all([
      import('../database/models/Session'),
      import('../database/models'),
    ]);
    const [owner, stranger] = await Promise.all([h.newUser(), h.newUser()]);
    const accountId = await h.newAccount(owner);
    const newSession = async (parentSessionId: string | null = null): Promise<string> => {
      const id = crypto.randomUUID();
      await Session.create({
        id,
        accountId,
        userId: owner,
        parentSessionId,
        projectId: null,
        noProject: true,
      });
      return id;
    };
    const first = await newSession();
    const second = await newSession();
    const third = await newSession();
    const subAgent = await newSession(second);
    const unrelated = await newSession();
    await Session.update({ replacedBySessionId: second }, { where: { id: first } });
    await Session.update({ replacedBySessionId: third }, { where: { id: second } });

    const insertImage = async (sessionId: string, name: string): Promise<string> => {
      const id = crypto.randomUUID();
      await sequelize.query(
        `INSERT INTO "sessionImages"
           ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "path", "data", "createdAt")
         VALUES ($1, $2, $3, 'agent', $4, 'image/png', 2, 1, 1, '/work/x.png', $5, clock_timestamp())`,
        { bind: [id, sessionId, owner, name, Buffer.from([1, 2])] },
      );
      return id;
    };
    const insertFile = async (sessionId: string, name: string): Promise<string> => {
      const id = crypto.randomUUID();
      await sequelize.query(
        `INSERT INTO "sessionFiles"
           ("id", "sessionId", "userId", "name", "kind", "mime", "bytes", "text", "data", "source", "messageId", "position", "createdAt")
         VALUES ($1, $2, $3, $4, 'text', 'text/plain', 2, 'hi', $5, 'user', $6, 0, clock_timestamp())`,
        { bind: [id, sessionId, owner, name, Buffer.from('hi'), crypto.randomUUID()] },
      );
      return id;
    };
    const insertAgentVideo = async (sessionId: string, name: string): Promise<string> => {
      const id = crypto.randomUUID();
      await sequelize.query(
        `INSERT INTO "sessionFiles"
           ("id", "sessionId", "userId", "name", "kind", "mime", "bytes", "codec", "data", "source", "path", "messageId", "position", "createdAt")
         VALUES ($1, $2, $3, $4, 'video', 'video/mp4', 2, 'h264', $5, 'agent', $4, NULL, NULL, clock_timestamp())`,
        { bind: [id, sessionId, owner, name, Buffer.from('hi')] },
      );
      return id;
    };
    const insertUnsentUpload = async (sessionId: string, name: string): Promise<void> => {
      await sequelize.query(
        `INSERT INTO "sessionFiles"
           ("id", "sessionId", "userId", "name", "kind", "mime", "bytes", "text", "data", "source", "messageId", "position", "createdAt")
         VALUES ($1, $2, $3, $4, 'text', 'text/plain', 2, 'hi', $5, 'user', NULL, NULL, clock_timestamp())`,
        { bind: [crypto.randomUUID(), sessionId, owner, name, Buffer.from('hi')] },
      );
    };
    const images = {
      first: await insertImage(first, 'first.png'),
      second: await insertImage(second, 'second.png'),
      third: await insertImage(third, 'third.png'),
    };
    await insertImage(subAgent, 'sub-agent.png');
    await insertImage(unrelated, 'unrelated.png');
    const files = {
      first: await insertFile(first, 'first.txt'),
      firstVideo: await insertAgentVideo(first, 'first.mp4'),
      secondVideo: await insertAgentVideo(second, 'second.mp4'),
      third: await insertFile(third, 'third.txt'),
    };
    await insertUnsentUpload(second, 'unsent.txt');
    await insertFile(subAgent, 'sub-agent.txt');
    await insertAgentVideo(subAgent, 'sub-agent.mp4');
    await insertFile(unrelated, 'unrelated.txt');
    await insertAgentVideo(unrelated, 'unrelated.mp4');

    const listed = async (session: string, kind: 'images' | 'files'): Promise<Array<string>> => {
      const response = await h.api(owner, 'GET', `/api/v1/sessions/${session}/${kind}`);
      expect(response.status).toBe(200);
      return response.json[kind].map((item: { id: string }) => item.id);
    };
    const wholeImages = [images.first, images.second, images.third];
    const wholeFiles = [files.first, files.firstVideo, files.secondVideo, files.third];
    for (const session of [first, second, third]) {
      expect(await listed(session, 'images')).toEqual(wholeImages);
      expect(await listed(session, 'files')).toEqual(wholeFiles);
    }
    expect((await listed(subAgent, 'images')).length).toBe(1);
    expect((await listed(unrelated, 'files')).length).toBe(2);
    const rows = (await h.api(owner, 'GET', `/api/v1/sessions/${third}/files`)).json.files;
    expect(
      rows.map((row: SessionFile) => [
        row.sessionId,
        row.source,
        row.kind,
        row.codec,
        row.messageId,
      ]),
    ).toEqual([
      [first, 'user', 'text', null, expect.any(String)],
      [first, 'agent', 'video', 'h264', null],
      [second, 'agent', 'video', 'h264', null],
      [third, 'user', 'text', null, expect.any(String)],
    ]);

    const opened = await fetch(`${mediaUrl}/images/${images.first}`, {
      headers: { 'x-test-user': String(owner) },
    });
    expect(opened.status).toBe(200);
    const strangerOpened = await fetch(`${mediaUrl}/images/${images.first}`, {
      headers: { 'x-test-user': String(stranger) },
    });
    expect(strangerOpened.status).toBe(404);
    expect((await h.api(stranger, 'GET', `/api/v1/sessions/${third}/images`)).status).toBe(404);
    expect((await h.api(stranger, 'GET', `/api/v1/sessions/${third}/files`)).status).toBe(404);
  });
});
