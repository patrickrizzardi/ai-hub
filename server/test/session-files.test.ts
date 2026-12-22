import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { strToU8 } from 'fflate';
import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import {
  ATTACHMENTS_PER_MESSAGE,
  SessionFileListSchema,
  SessionFileSchema,
} from '../../shared/validation/SessionFile';
import type { SessionFile } from '../../shared/validation/SessionFile';
import { TranscriptSchema } from '../../shared/validation/Transcript';
import type { startTurn } from '../modules/claude/execute';
import { createTurnInput, promptOf } from '../modules/claude/turnInput';
import type { Message, TurnPrompt } from '../modules/claude/turnInput';
import { pushStamper } from '../modules/images/send';
import { docxBytes, pdfBytes } from './fileFixtures';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';
import { storeConversationMarker } from './storingTranscript';

/*
 * A session's files (modules/files/, shared/validation/SessionFile.ts) through the real app, the
 * real media listener and a real database (harness.ts), with the agent runner replaced by a stub
 * that records what each turn was given and ends at once: no real agent runs. What the images
 * share with them (chunked upload, claim and link) is tested in session-images.test.ts; here are the
 * file-only contracts, each High tier (untrusted input, data integrity, authorization) or the
 * Medium-tier send flow, tested once at its edges.
 */

const prompts: Array<TurnPrompt> = [];
const stubRunner: typeof startTurn = (prompt, session, _options, { emit, openingId }) => {
  prompts.push(prompt);
  const input = createTurnInput();
  const stamped = pushStamper(session.id, {
    image: (image) => {
      emit({ type: 'imageAdded', image, sessionId: session.id });
    },
    file: (file) => {
      emit({ type: 'fileAdded', file, sessionId: session.id });
    },
  });
  stamped(input.push(prompt, undefined, openingId), prompt);
  const done = (async () => {
    await Bun.sleep(5);
    input.close();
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
      blocks: [],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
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
  const send = (message: Message): string | null => {
    const pushed = promptOf(message);
    return stamped(input.push(pushed, 'next'), pushed);
  };
  return { send, cancel: () => {}, done };
};

let h: Harness;
let mediaUrl: string;
let closeMedia: () => Promise<void>;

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

const setUp = async (): Promise<{ user: number; sessionId: string }> => {
  const user = await h.newUser();
  const accountId = await h.newAccount(user);
  const agentId = await h.newAgent(user, { name: 'Helper' });
  const { default: Session } = await import('../database/models/Session');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId,
    userId: user,
    agentId,
    projectId: null,
    noProject: true,
    title: 'Papers',
  });
  await storeConversationMarker(sessionId);
  return { user, sessionId };
};

const media = async (
  user: number | null,
  method: 'PUT' | 'GET',
  path: string,
  body?: Uint8Array,
): Promise<Response> =>
  fetch(`${mediaUrl}${path}`, {
    method,
    headers: {
      ...(user === null ? {} : { 'x-test-user': String(user) }),
      origin: TEST_ORIGIN,
      'content-type': 'application/octet-stream',
    },
    ...(body === undefined ? {} : { body }),
  });

const announce = async (
  user: number,
  sessionId: string,
  name: string,
  bytes: number,
  mime = '',
): Promise<{ status: number; json: Record<string, unknown> }> =>
  h.api(user, 'POST', `/api/v1/sessions/${sessionId}/uploads`, { name, mime, bytes });

// Uploads `bytes` under `name` in chunks of `size`; answers the last chunk's status and body.
const upload = async (
  user: number,
  sessionId: string,
  name: string,
  bytes: Uint8Array,
  size = 512 * 1024,
): Promise<{ status: number; id: string; json: { file?: SessionFile; error?: string } }> => {
  const started = await announce(user, sessionId, name, bytes.length);
  expect(started.status).toBe(201);
  const id = (started.json['upload'] as { id: string }).id;
  let last = { status: 0, json: {} };
  for (let offset = 0; offset < bytes.length; offset += size) {
    const answer = await media(
      user,
      'PUT',
      `/uploads/${id}/chunk?offset=${offset}`,
      bytes.subarray(offset, offset + size),
    );
    last = { status: answer.status, json: (await answer.json()) as object };
  }
  return { ...last, id };
};

const fileOf = async (
  user: number,
  sessionId: string,
  name: string,
  bytes: Uint8Array,
): Promise<SessionFile> => {
  const done = await upload(user, sessionId, name, bytes);
  expect(done.status).toBe(200);
  return v.parse(SessionFileSchema, done.json.file);
};

// The content blocks the CLI is sent for a recorded prompt (turnInput.ts): what the agent reads.
const blocksSentFor = async (prompt: TurnPrompt | undefined): Promise<unknown> => {
  const input = createTurnInput();
  input.push(prompt ?? '');
  input.close();
  for await (const message of input.iterable) return message.message.content;
  return null;
};

const CSV = strToU8('code,word\n7431,pelican\n');
const HTML = strToU8('<script>alert(1)</script><p>hi</p>');

describe('a file upload', () => {
  // High tier (untrusted input). Bug caught: the kind taken from the announced type or the name
  // alone (a docx served as a pdf), the converted text or bytes in the answer, a client that
  // lost the last answer never learning its upload became a file, or a bad file's refusal not
  // naming why.
  test('finishes as a file of the kind found in its bytes, and is reported by GET /uploads', async () => {
    const { user, sessionId } = await setUp();
    const pdf = await upload(user, sessionId, 'paper.pdf', pdfBytes(3), 1000);
    expect(pdf.status).toBe(200);
    expect(v.parse(SessionFileSchema, pdf.json.file)).toMatchObject({
      name: 'paper.pdf',
      kind: 'pdf',
      mime: 'application/pdf',
      pages: 3,
      messageId: null,
      sessionId,
    });
    const csv = await fileOf(user, sessionId, 'data.csv', CSV);
    expect(csv).toMatchObject({ kind: 'text', mime: 'text/plain', pages: null, bytes: CSV.length });
    const docx = await fileOf(user, sessionId, 'memo.docx', docxBytes('the plan'));
    expect(docx).toMatchObject({ kind: 'docx', pages: null });
    expect(JSON.stringify(docx)).not.toContain('the plan');
    const again = await h.api(user, 'GET', `/api/v1/uploads/${pdf.id}`);
    expect(again.status).toBe(200);
    expect(v.parse(SessionFileSchema, again.json['file']).id).toBe(pdf.json.file?.id ?? '');
  });

  // High tier (untrusted input). Bug caught: a name or size that is not a kind's accepted at the
  // announce (a NUL in the name or type answering 500), or bytes of another kind (a text file called .pdf, a pdf called .docx) kept, and
  // an upload that failed its check left behind.
  test('refuses, with a sentence, a name or size no kind takes and bytes that are not the kind', async () => {
    const { user, sessionId } = await setUp();
    const refusedName = await announce(user, sessionId, 'tool.exe', 10);
    expect(refusedName.status).toBe(400);
    expect(JSON.stringify(refusedName.json)).toContain('Only PDF, Word');
    const refusedSize = await announce(user, sessionId, 'big.txt', 256 * 1024 + 1);
    expect(refusedSize.status).toBe(400);
    expect(JSON.stringify(refusedSize.json)).toContain('A text file can be at most 256 KB.');
    // a NUL, which a text column refuses, is refused at the announce, not a 500 at the insert
    const nulName = await announce(user, sessionId, 'a\u0000b.txt', 10);
    expect(nulName.status).toBe(400);
    expect(JSON.stringify(nulName.json)).toContain('A file name cannot hold a NUL character.');
    expect((await announce(user, sessionId, 'a.txt', 10, 'text/\u0000plain')).status).toBe(400);
    const fake = await upload(user, sessionId, 'fake.pdf', strToU8('just words'));
    expect(fake.status).toBe(400);
    expect(fake.json.error).toBe('This file is not a PDF the hub can read.');
    const wrong = await upload(user, sessionId, 'wrong.docx', pdfBytes(1));
    expect(wrong.status).toBe(400);
    expect(wrong.json.error).toContain('Older .doc, .xls and .ppt files are not taken.');
    expect((await h.api(user, 'GET', `/api/v1/uploads/${fake.id}`)).status).toBe(404);
  });
});

describe('a file download', () => {
  // High tier (untrusted input: a stored file opened as a page must run nothing). Bug caught: an
  // .html file served as html (it would run in the app's origin), a PDF not served inline as a pdf,
  // an Office file shown instead of saved, a missing nosniff, a missing sandbox policy on text or Office
  // files or one left on a PDF (a blank PDF tab), a name that does not
  // reach Content-Disposition, or other bytes than the original.
  test('serves pdf and text inline, text as plain text, Office files as attachments, and the sandbox on all but a pdf', async () => {
    const { user, sessionId } = await setUp();
    const pdf = pdfBytes(1);
    const docx = docxBytes('hello');
    const cases = [
      { name: 'page.html', bytes: HTML, type: 'text/plain; charset=utf-8', disposition: 'inline' },
      { name: 'paper.pdf', bytes: pdf, type: 'application/pdf', disposition: 'inline' },
      {
        name: 'Plan ünï.docx',
        bytes: docx,
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        disposition: 'attachment',
      },
    ];
    for (const { name, bytes, type, disposition } of cases) {
      const file = await fileOf(user, sessionId, name, bytes);
      const response = await media(user, 'GET', `/files/${file.id}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(type);
      expect(response.headers.get('content-disposition')).toBe(
        `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
      );
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      // Chrome's PDF viewer shows nothing for a PDF served under a sandbox policy
      expect(response.headers.get('content-security-policy')).toBe(
        type === 'application/pdf' ? null : 'sandbox',
      );
      expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
      expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    }
  });
});

describe("one user's files, reached by another", () => {
  // High tier (authorization). Bug caught: any file route that lets B read A's file, list A's
  // session's files, delete A's file or finish A's upload, or serve a file with no sign-in.
  test('answers 404 for every one of them and 401 unsigned', async () => {
    const a = await setUp();
    const b = await setUp();
    const file = await fileOf(a.user, a.sessionId, 'a.csv', CSV);
    const started = await announce(a.user, a.sessionId, 'later.csv', 10);
    const uploadId = (started.json['upload'] as { id: string }).id;
    const asB = async (method: string, path: string): Promise<number> =>
      (await h.api(b.user, method, path)).status;
    expect(await asB('GET', `/api/v1/sessions/${a.sessionId}/files`)).toBe(404);
    expect(await asB('DELETE', `/api/v1/files/${file.id}`)).toBe(404);
    expect(await asB('GET', `/api/v1/uploads/${uploadId}`)).toBe(404);
    expect((await announce(b.user, a.sessionId, 'x.csv', 10)).status).toBe(404);
    expect((await media(b.user, 'GET', `/files/${file.id}`)).status).toBe(404);
    expect(
      (await media(b.user, 'PUT', `/uploads/${uploadId}/chunk?offset=0`, strToU8('0123456789')))
        .status,
    ).toBe(404);
    expect((await media(null, 'GET', `/files/${file.id}`)).status).toBe(401);
    expect((await media(a.user, 'GET', `/files/${file.id}`)).status).toBe(200);
  });
});

describe('a message with files', () => {
  // High tier (data integrity) with the Medium-tier send flow. Bug caught: a file that does not reach
  // the agent (a PDF not as a document block, another file not as an attachment text block, the
  // order wrong, an empty text block on a message of files alone), a file's messageId not the id the
  // sender is told, no fileAdded, a file taken by two messages or another session's file taken, a
  // file deletable once in a message, the file's text showing as the user's words in the
  // transcript, or a file the transcript does not carry on its message.
  test('reaches the agent as blocks, is linked to its message and shows in the transcript', async () => {
    const { user, sessionId } = await setUp();
    const other = await setUp();
    const pdfData = pdfBytes(2);
    const pdf = await fileOf(user, sessionId, 'paper.pdf', pdfData);
    const csv = await fileOf(user, sessionId, 'data.csv', CSV);
    const docx = await fileOf(user, sessionId, 'memo.docx', docxBytes('the plan'));
    const unsent = await fileOf(user, sessionId, 'later.csv', CSV);
    const elsewhere = await fileOf(other.user, other.sessionId, 'theirs.csv', CSV);
    expect((await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/files`)).json).toEqual({
      files: [],
    });
    const socket = h.connect(user);
    await socket.opened;
    let sentId = '';
    try {
      const before = prompts.length;
      socket.send({ type: 'send', sessionId, text: '', fileIds: [csv.id, pdf.id, docx.id] });
      const sent = await socket.next((m) => m.type === 'sent');
      sentId = sent.id;
      const added = await socket.next((m) => m.type === 'fileAdded' && m.file.id === csv.id);
      expect(added.file.messageId).toBe(sent.id);
      await socket.next((m) => m.type === 'turnEnd');
      const [prompt] = prompts.slice(before);
      expect(await blocksSentFor(prompt)).toEqual([
        {
          type: 'document',
          source: {
            type: 'base64',
            media_type: 'application/pdf',
            data: Buffer.from(pdfData).toString('base64'),
          },
          title: 'paper.pdf',
        },
        {
          type: 'text',
          text: '<attachment name="data.csv" kind="text">\ncode,word\n7431,pelican\n\n</attachment>',
        },
        {
          type: 'text',
          text: expect.stringMatching(
            /^<attachment name="memo\.docx" kind="docx">\nthe plan\n<\/attachment>$/,
          ),
        },
        // the hub's ids block (claude/turnInput.ts idBlock): the PDF first, then the others
        {
          type: 'text',
          text: `<attachments>\nfile id="${pdf.id}" name="paper.pdf" kind="pdf"\nfile id="${csv.id}" name="data.csv" kind="text"\nfile id="${docx.id}" name="memo.docx" kind="docx"\n</attachments>`,
        },
      ]);
      // taken already, or another session's: the whole send is refused, and nothing is taken
      for (const fileIds of [
        [unsent.id, csv.id],
        [unsent.id, elsewhere.id],
      ]) {
        const errors = socket.received.filter((m) => m.type === 'error').length;
        socket.send({ type: 'send', sessionId, text: 'again', fileIds });
        await socket.next(
          (m) =>
            m.type === 'error' && socket.received.filter((e) => e.type === 'error').length > errors,
        );
      }
      expect(socket.received.filter((m) => m.type === 'error').map((m) => m.message)).toEqual([
        expect.stringContaining('not an upload of this session waiting to be sent'),
        expect.stringContaining('not an upload of this session waiting to be sent'),
      ]);
      expect(prompts.length).toBe(before + 1);
    } finally {
      await socket.close();
    }
    expect((await h.api(user, 'DELETE', `/api/v1/files/${csv.id}`)).status).toBe(409);
    const listed = v.parse(
      SessionFileListSchema,
      (await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/files`)).json,
    );
    expect(listed.files.map(({ id }) => id).sort()).toEqual([csv.id, docx.id, pdf.id].sort());
    expect(listed.files.every(({ messageId }) => messageId === sentId)).toBe(true);

    // the transcript: the message the CLI stored for the send, its attachment text left out
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const entry = {
      type: 'user',
      uuid: sentId,
      timestamp: '2026-12-08T06:00:00.000Z',
      message: {
        role: 'user',
        content: [
          {
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: 'x' },
          },
          { type: 'text', text: '<attachment name="data.csv" kind="text">\nx\n</attachment>' },
          { type: 'text', text: 'what is in them?' },
        ],
      },
    } as unknown as SessionStoreEntry;
    await sessionStore.append({ projectKey: 'p', sessionId }, [entry]);
    const answer = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/messages`);
    expect(answer.text).not.toContain('pelican');
    const { messages } = v.parse(TranscriptSchema, answer.json);
    const [message] = messages;
    expect(message?.type === 'message' ? message.text : null).toBe('what is in them?');
    expect(message?.type === 'message' ? message.files?.map(({ id }) => id) : null).toEqual([
      csv.id,
      pdf.id,
      docx.id,
    ]);
    expect((await h.api(user, 'DELETE', `/api/v1/files/${unsent.id}`)).status).toBe(204);
  });

  // High tier (untrusted input), the socket schema. Bug caught: a ninth attachment taken on one
  // message counting images and files apart, or one file named twice.
  test('refuses a ninth attachment, images and files together, and a file named twice', async () => {
    const { user, sessionId } = await setUp();
    expect(ATTACHMENTS_PER_MESSAGE).toBe(8);
    const socket = h.connect(user);
    await socket.opened;
    try {
      const ids = (count: number): Array<string> =>
        Array.from({ length: count }, () => crypto.randomUUID());
      const [one] = ids(1);
      const frames = [
        { fileIds: ids(9) },
        { fileIds: ids(5), imageIds: ids(4) },
        { fileIds: [one, one] },
      ];
      for (const frame of frames) {
        const errors = socket.received.filter((m) => m.type === 'error').length;
        socket.send({ type: 'send', sessionId, text: 'x', ...frame });
        await socket.next(
          (m) =>
            m.type === 'error' && socket.received.filter((e) => e.type === 'error').length > errors,
        );
      }
      expect(socket.received.filter((m) => m.type === 'error').map((m) => m.message)).toEqual([
        'Invalid message',
        'Invalid message',
        'Invalid message',
      ]);
      expect(socket.received.some((m) => m.type === 'sent')).toBe(false);
    } finally {
      await socket.close();
    }
  });
});

describe('the sweep of abandoned files', () => {
  // High tier (data integrity). Bug caught: a file no message took kept for good, or one in a
  // message, or a fresh one, deleted.
  test('deletes unsent files over a day old, and nothing else', async () => {
    const { user, sessionId } = await setUp();
    const { sweepAbandoned } = await import('../modules/images/store');
    const { sequelize } = await import('../database/models');
    const unsentOld = await fileOf(user, sessionId, 'a.csv', CSV);
    const sentOld = await fileOf(user, sessionId, 'b.csv', CSV);
    const unsentNew = await fileOf(user, sessionId, 'c.csv', CSV);
    await sequelize.query(
      `UPDATE "sessionFiles" SET "createdAt" = now() - interval '25 hours' WHERE "id" IN ($1, $2)`,
      { bind: [unsentOld.id, sentOld.id] },
    );
    await sequelize.query(
      `UPDATE "sessionFiles" SET "messageId" = $2, "position" = 0 WHERE "id" = $1`,
      { bind: [sentOld.id, crypto.randomUUID()] },
    );
    await sweepAbandoned();
    const exists = async (id: string): Promise<boolean> =>
      (
        await sequelize.query(`SELECT 1 FROM "sessionFiles" WHERE "id" = $1`, {
          bind: [id],
          type: QueryTypes.SELECT,
        })
      ).length === 1;
    expect(await exists(unsentOld.id)).toBe(false);
    expect(await exists(sentOld.id)).toBe(true);
    expect(await exists(unsentNew.id)).toBe(true);
  });
});

describe("the session's file list", () => {
  // High tier (data integrity). Bug caught: a message's files listed in the order they finished
  // uploading, so a client filling a live message from this list showed them in another order than
  // the transcript and a reload did.
  test('lists a message by its files in the order attached, messages oldest first', async () => {
    const { user, sessionId } = await setUp();
    const { sequelize } = await import('../database/models');
    const first = await fileOf(user, sessionId, 'first.csv', CSV);
    const second = await fileOf(user, sessionId, 'second.csv', CSV);
    const third = await fileOf(user, sessionId, 'third.csv', CSV);
    const fourth = await fileOf(user, sessionId, 'fourth.csv', CSV);
    // finished in the order first..fourth; one message took them attached as third, first, second,
    // and a later one took the fourth
    const earlier = crypto.randomUUID();
    const later = crypto.randomUUID();
    for (const [file, messageId, position] of [
      [third, earlier, 0],
      [first, earlier, 1],
      [second, earlier, 2],
      [fourth, later, 0],
    ] as const) {
      await sequelize.query(
        `UPDATE "sessionFiles" SET "messageId" = $2, "position" = $3 WHERE "id" = $1`,
        { bind: [file.id, messageId, position] },
      );
    }
    const listed = v.parse(
      SessionFileListSchema,
      (await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/files`)).json,
    );
    expect(listed.files.map(({ name }) => name)).toEqual([
      'third.csv',
      'first.csv',
      'second.csv',
      'fourth.csv',
    ]);
  });
});
