import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { strToU8 } from 'fflate';
import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { SessionFileSchema } from '../../shared/validation/SessionFile';
import { TranscriptSchema } from '../../shared/validation/Transcript';
import { docxBytes, pdfBytes } from './fileFixtures';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness, SocketClient } from './harness';
import { chainOf, settleRuns, stubRunner, textOf, toolsOf } from './turnStub';
import type { Run } from './turnStub';

/*
 * share_file (modules/files/share.ts, claude/tools/shareFile.ts) through the real hub: the app, the
 * database, the hub tools and the media listener, with only the agent runner replaced by a stub
 * (turnStub.ts). What the file tool shares with share_image (the confined read) is tested in
 * session-images.test.ts; here are the file-only contracts: what a file may be, where an agent's
 * file is kept out of the owner's message flow, and how it is passed on and shown.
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
  await Promise.all(sockets.splice(0).map(async (socket) => socket.close()));
});

const NOTES = 'code,word\n7431,pelican\n';

const sessionOf = async (): Promise<{ user: number; sessionId: string }> => {
  const user = await h.newUser();
  const accountId = await h.newAccount(user);
  const agentId = await h.newAgent(user, { name: 'Writer', tools: [] });
  const { default: Session } = await import('../database/models/Session');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId,
    userId: user,
    agentId,
    projectId: null,
    noProject: true,
    title: 'Reports',
  });
  return { user, sessionId };
};

// The row an agent's shared file left, with what the model would read of it.
const rowOf = async (fileId: string) => {
  const { sequelize } = await import('../database/models');
  const [row] = await sequelize.query<{
    source: string;
    path: string | null;
    messageId: string | null;
    kind: string;
    text: string | null;
  }>(`SELECT "source", "path", "messageId", "kind", "text" FROM "sessionFiles" WHERE "id" = $1`, {
    bind: [fileId],
    type: QueryTypes.SELECT,
  });
  return row;
};

describe('share_file reads only what an owner could upload, from inside the session’s folders', () => {
  // High tier (untrusted input: the model names the path and the bytes). Bug caught, one each: a
  // path outside the working directory or through a symlink read; a file stored under a kind its
  // bytes are not (a name that says pdf over text), an extension no kind takes, an empty file, a
  // text file over its 256 KB cap or a file over 20 MB stored; an Office file stored without its
  // text; a good file refused. The confined read itself is tested once with share_image.
  test('accepts a PDF, a text file and a Word document, and refuses the rest with a reason (a zip must be one)', async () => {
    const { user, sessionId } = await sessionOf();
    const { shareFile } = await import('../modules/files/share');
    const base = await mkdtemp(join(tmpdir(), 'share-file-'));
    try {
      const root = join(base, 'cwd');
      const other = join(base, 'other');
      const scratch = join(base, 'scratch');
      for (const folder of [join(root, 'out'), other, join(scratch, 'tmp')]) {
        await mkdir(folder, { recursive: true });
      }
      await writeFile(join(root, 'out', 'brief.pdf'), pdfBytes(2));
      await writeFile(join(root, 'out', 'notes.csv'), NOTES);
      await writeFile(join(root, 'out', 'report.docx'), docxBytes('Quarterly report'));
      await writeFile(join(scratch, 'tmp', 'log.txt'), 'in the sandbox tmp');
      await writeFile(join(other, 'secret.txt'), 'not yours');
      await symlink(join(other, 'secret.txt'), join(root, 'leak.txt'));
      await writeFile(join(root, 'fake.pdf'), 'plain text, not a PDF');
      await writeFile(join(root, 'bundle.zip'), 'PK');
      await writeFile(join(root, 'empty.txt'), '');
      await writeFile(join(root, 'long.txt'), 'x'.repeat(256 * 1024 + 1));
      await writeFile(join(root, 'huge.pdf'), Buffer.alloc(20 * 1024 * 1024 + 1));
      const run = { tmp: join(scratch, 'tmp'), home: { inside: '/home/agent', outside: scratch } };
      const share = async (path: string): Promise<string> =>
        shareFile({ userId: user, sessionId, cwd: root, scratch: run, path }).then(
          (file) => `ok ${file.kind} ${file.path} ${file.name}`,
          (error: unknown) => `refused ${(error as Error).message}`,
        );
      const cases: Array<[string, string]> = [
        ['out/brief.pdf', 'ok pdf out/brief.pdf brief.pdf'],
        ['out/notes.csv', 'ok text out/notes.csv notes.csv'],
        ['out/report.docx', 'ok docx out/report.docx report.docx'],
        ['/tmp/log.txt', 'ok text /tmp/log.txt log.txt'],
        [
          '../other/secret.txt',
          'refused "../other/secret.txt" is not inside your working directory',
        ],
        ['leak.txt', 'refused "leak.txt" is not inside your working directory'],
        ['fake.pdf', 'refused This file is not a PDF'],
        ['bundle.zip', 'refused This file is not a .zip archive'],
        ['empty.txt', 'refused This file is empty.'],
        ['long.txt', 'refused 257 KB. The limit is 256 KB.'],
        ['huge.pdf', 'refused 20.1 MB. The limit is 20 MB.'],
        ['out', 'refused Only PDF, Word'],
        ['missing.pdf', 'refused No file at'],
      ];
      const outcomes = await Promise.all(
        cases.map(async ([path, expected]) => {
          const outcome = await share(path);
          return [path, outcome.startsWith(expected) ? expected : outcome];
        }),
      );
      expect(outcomes).toEqual(cases);
      const { sequelize } = await import('../database/models');
      const stored = await sequelize.query<{
        name: string;
        source: string;
        messageId: string | null;
        text: string | null;
      }>(
        `SELECT "name", "source", "messageId", "text" FROM "sessionFiles" WHERE "sessionId" = $1`,
        { bind: [sessionId], type: QueryTypes.SELECT },
      );
      expect(
        stored.map(({ name, source, messageId }) => `${name} ${source} ${messageId}`).sort(),
      ).toEqual([
        'brief.pdf agent null',
        'log.txt agent null',
        'notes.csv agent null',
        'report.docx agent null',
      ]);
      // the conversion ran: the model reads the Word file as text
      expect(stored.find(({ name }) => name === 'report.docx')?.text).toContain('Quarterly report');
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

// The asker shares a file, as an agent does, and answers the call's result.
const shareFrom = async (
  run: Run,
  name: string,
  bytes: Uint8Array,
): Promise<{ id: string; meta: unknown; text: string }> => {
  await mkdir(run.options.cwd, { recursive: true });
  await writeFile(join(run.options.cwd, name), bytes);
  const definition = (run.options.hubTools?.tools ?? []).find(
    ({ name: tool }) => tool === 'share_file',
  );
  if (definition === undefined) throw new Error('the run has no share_file');
  const result = (await definition.handler(
    { path: name },
    { signal: new AbortController().signal },
  )) as {
    content: Array<{ text: string }>;
    _meta?: Record<string, unknown>;
    isError?: boolean;
  };
  const text = result.content[0]?.text ?? '';
  const id = /fileId: (\S+)/.exec(text)?.[1];
  if (id === undefined) throw new Error(`not shared: ${text}`);
  return { id, meta: result._meta, text };
};

const follow = async (user: number, sessionId: string): Promise<SocketClient> => {
  const socket = h.connect(user);
  sockets.push(socket);
  await socket.opened;
  socket.send({ type: 'subscribe', sessionIds: [sessionId] });
  await socket.next((message) => message.type === 'subscribed');
  return socket;
};

describe('a file the agent shared', () => {
  // High tier (data integrity: the owner's message flow must not take or lose an agent's file) with
  // the Medium-tier tool flow. Bug caught, one each: no fileAdded before the result, or the
  // result's _meta missing the id (a reload never shows the file); the file missing from GET /files
  // (the Media viewer's list) or taken by a message's claim as an owner upload; the owner deleting it through
  // DELETE /files; the hourly sweep deleting it as an abandoned upload; the owner unable to open it.
  test('is reported and marked, in no message, and kept by the sweep and the owner’s routes', async () => {
    const { user, asker } = await chainOf(h, 'sf1');
    const socket = await follow(user, asker.sessionId);
    const shared = await shareFrom(asker, 'notes.csv', strToU8(NOTES));
    expect(shared.meta).toEqual({ 'hub/fileId': shared.id });
    expect(shared.text).toContain('notes.csv (text, 23 bytes)');
    const event = await socket.next((m) => m.type === 'fileAdded' && m.file.id === shared.id);
    expect(event.file).toMatchObject({ source: 'agent', path: 'notes.csv', messageId: null });
    expect(v.parse(SessionFileSchema, event.file).forwardedByAgentName).toBeNull();

    const listed = await h.api(user, 'GET', `/api/v1/sessions/${asker.sessionId}/files`);
    expect(listed.json['files']).toEqual([event.file]);
    const deleted = await h.api(user, 'DELETE', `/api/v1/files/${shared.id}`);
    expect(deleted.status).toBe(409);
    const { claimAttachments } = await import('../modules/images/send');
    await expect(claimAttachments(user, asker.sessionId, [], [shared.id])).rejects.toThrow();
    const { sequelize } = await import('../database/models');
    await sequelize.query(
      `UPDATE "sessionFiles" SET "createdAt" = now() - interval '25 hours' WHERE "id" = $1`,
      { bind: [shared.id] },
    );
    const { sweepAbandoned } = await import('../modules/images/store');
    await sweepAbandoned();
    expect(await rowOf(shared.id)).toMatchObject({ source: 'agent', messageId: null });
    const served = await fetch(`${mediaUrl}/files/${shared.id}`, {
      headers: { 'x-test-user': String(user), origin: TEST_ORIGIN },
    });
    expect(served.status).toBe(200);
    expect(await served.text()).toBe(NOTES);
  });

  const filesCarriedBy = async (user: number, sessionId: string) => {
    const answer = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/messages`);
    return v
      .parse(TranscriptSchema, answer.json)
      .messages.flatMap((entry) => (entry.type === 'message' ? (entry.files ?? []) : []));
  };

  // Medium tier with the High-tier edge of who sees whose file. Bug caught, one each: forward_file
  // refusing a file the agent shared (the exit check: the id passes on), or sending to the wrong
  // chat; dispatch_agent's attachmentIds refusing it; the copy not tagged as a forward from the
  // sending agent (the receiver's chat would show an owner upload); another session's shared file
  // passed by its id alone.
  test('passes on by forward_file and dispatch_agent attachmentIds as a tagged copy, and only from its own session', async () => {
    const { user, root, lead, asker } = await chainOf(h, 'sf2');
    const fromAsker = await shareFrom(asker, 'notes.csv', strToU8(NOTES));
    const forwarded = await toolsOf(asker)('forward_file', {
      fileId: fromAsker.id,
      to: 'dispatcher',
    });
    expect(forwarded.isError).toBeUndefined();
    const fromRoot = await shareFrom(root, 'brief.pdf', pdfBytes(1));
    const dispatched = await toolsOf(root)('dispatch_agent', {
      sessionId: lead.sessionId,
      text: 'read this',
      attachmentIds: [fromRoot.id],
    });
    expect(dispatched.isError).toBeUndefined();

    // the stub stores each message it reads in the transcript, so poll for both copies
    const received = await (async () => {
      for (let tries = 0; tries < 400; tries += 1) {
        const files = await filesCarriedBy(user, lead.sessionId);
        if (files.length === 2) return files;
        await Bun.sleep(5);
      }
      throw new Error('the transcript never showed both files');
    })();
    expect(
      received
        .map(({ name, source, forwardedByAgentName }) => [name, source, forwardedByAgentName])
        .sort(),
    ).toEqual([
      ['brief.pdf', 'forward', 'Root'],
      ['notes.csv', 'forward', 'Asker'],
    ]);
    expect(received.every(({ id }) => id !== fromAsker.id && id !== fromRoot.id)).toBe(true);

    // Lead may not pass Asker's shared file: it is not in Lead's session.
    const refused = await toolsOf(lead)('dispatch_agent', {
      sessionId: asker.sessionId,
      text: 'again',
      attachmentIds: [fromAsker.id],
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain(fromAsker.id);
  });

  // Medium tier. Bug caught: the file missing under its call after a reload (no entry, or an entry
  // placed before the result), a result's _meta naming another session's file showing that file, and
  // an entry that renumbers the entries around it.
  test('is an entry of the transcript right after the result of its call, and only its own session’s', async () => {
    const { user, sessionId } = await sessionOf();
    const { shareFile } = await import('../modules/files/share');
    const folder = await mkdtemp(join(tmpdir(), 'share-file-transcript-'));
    try {
      await writeFile(join(folder, 'notes.csv'), NOTES);
      const own = await shareFile({ userId: user, sessionId, cwd: folder, path: 'notes.csv' });
      const stranger = await sessionOf();
      const theirs = await shareFile({
        userId: stranger.user,
        sessionId: stranger.sessionId,
        cwd: folder,
        path: 'notes.csv',
      });
      const at = (second: number): string => `2026-11-09T06:00:0${second}.000Z`;
      const call = (id: string, name: string, second: number): Array<unknown> => [
        {
          type: 'assistant',
          uuid: crypto.randomUUID(),
          timestamp: at(second),
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id, name, input: { path: 'notes.csv' } }],
          },
        },
      ];
      const result = (id: string, fileId: string, second: number): unknown => ({
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: at(second),
        mcpMeta: { _meta: { 'hub/fileId': fileId } },
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'Shared' }] },
          ],
        },
      });
      const entries = [
        ...call('t1', 'mcp__hub__share_file', 1),
        result('t1', own.id, 2),
        ...call('t2', 'mcp__hub__share_file', 3),
        result('t2', theirs.id, 4),
        {
          type: 'assistant',
          uuid: crypto.randomUUID(),
          timestamp: at(5),
          message: { role: 'assistant', content: [{ type: 'text', text: 'Shared it.' }] },
        },
      ] as unknown as Array<SessionStoreEntry>;
      const { sessionStore } = await import('../modules/claude/sessionStore');
      await sessionStore.append({ projectKey: 'p', sessionId }, entries);
      const answer = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/messages`);
      const { messages, total } = v.parse(TranscriptSchema, answer.json);
      // the second result's file row counts, as an image's does, though no file of this session shows
      expect(total).toBe(7);
      expect(
        messages.map((entry) =>
          entry.type === 'file' ? [entry.index, 'file', entry.file.id] : [entry.index, entry.type],
        ),
      ).toEqual([
        [0, 'toolUse'],
        [1, 'toolResult'],
        [2, 'file', own.id],
        [3, 'toolUse'],
        [4, 'toolResult'],
        [6, 'message'],
      ]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
