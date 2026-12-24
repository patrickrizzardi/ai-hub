import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { strToU8 } from 'fflate';
import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { ATTACHMENTS_PER_MESSAGE } from '../../shared/validation/SessionFile';
import { TranscriptSchema } from '../../shared/validation/Transcript';
import { pdfBytes } from './fileFixtures';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';
import {
  chainOf,
  dispatched,
  release,
  runs,
  settleRuns,
  stubRunner,
  textOf,
  toolsOf,
  until,
} from './turnStub';
import type { Chain, Run } from './turnStub';

/*
 * dispatch_agent's, consult_agent's, ask_agent's and answer_agent's attachmentIds and forward_file through the real hub: the app, the database,
 * dispatch, the hub tools and the media listener, with only the agent runner replaced by the stub
 * of turnStub.ts, which takes the hub's own turn input. What a receiving agent reads is the blocks
 * the stub took, so a break in any hop (the authorization, the copy, the claim, the link, the turn
 * input) shows as a missing or wrong block. The owner's attachments are uploaded through the real
 * upload routes and sent with the owner's own dispatch, so the agent's `<attachments>` ids block is
 * the one a real run is given.
 *
 * High tier for who may pass what to whom (data of the owner that another session, user or an
 * unsent upload must never reach); Medium for the delivery flow.
 */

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

afterEach(async () => {
  await settleRuns();
});

const NOTES = strToU8('code,word\n7431,pelican\n');
const ONE_PIXEL_PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
    'base64',
  ),
);

// Uploads `bytes` through the real upload routes into `sessionId`; answers the new attachment's id.
const uploaded = async (
  user: number,
  sessionId: string,
  name: string,
  bytes: Uint8Array,
  mime = '',
): Promise<string> => {
  const started = await h.api(user, 'POST', `/api/v1/sessions/${sessionId}/uploads`, {
    name,
    mime,
    bytes: bytes.length,
  });
  expect(started.status).toBe(201);
  const uploadId = (started.json['upload'] as { id: string }).id;
  const done = await fetch(`${mediaUrl}/uploads/${uploadId}/chunk?offset=0`, {
    method: 'PUT',
    headers: {
      'x-test-user': String(user),
      origin: TEST_ORIGIN,
      'content-type': 'application/octet-stream',
    },
    body: bytes,
  });
  expect(done.status).toBe(200);
  const body = (await done.json()) as { file?: { id: string }; image?: { id: string } };
  const id = body.file?.id ?? body.image?.id;
  if (id === undefined) throw new Error(`not uploaded: ${JSON.stringify(body)}`);
  return id;
};

interface Sent {
  image: string;
  pdf: string;
  notes: string;
}

type Taken = Run['taken'][number];

interface Block {
  type: string;
  [key: string]: unknown;
}

const blocksOf = (message: Taken): Array<Block> => {
  const content = message.message.content;
  return typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : (content as unknown as Array<Block>);
};

const textBlocksOf = (message: Taken): Array<string> =>
  blocksOf(message).flatMap((block) => (block.type === 'text' ? [String(block['text'])] : []));

// The hub ids of the `<attachments>` block of a message the stub took, in the block's order; undefined
// when the message has none.
const idsOf = (message: Taken): Array<string> | undefined => {
  const block = textBlocksOf(message).find((text) => text.startsWith('<attachments>\n'));
  return block === undefined
    ? undefined
    : [...block.matchAll(/id="([0-9a-f-]{36})"/g)].map((match) => match[1] ?? '');
};

// The first message `run` takes after its first `before`, that carries an ids block.
const withIds = async (run: Run, before: number): Promise<Taken> =>
  until(() => run.taken.slice(before).find((message) => idsOf(message) !== undefined));

// The owner attaches a PNG, a PDF and a text file to a message to Root and sends it. The ids the
// agent is told of are the ones in the ids block of the message Root's turn took, as the agent reads
// them.
const ownerSends = async (chain: Chain, tag: string): Promise<Sent> => {
  const { user, root } = chain;
  const [image = '', pdf = '', notes = ''] = await Promise.all([
    uploaded(user, root.sessionId, 'shot.png', ONE_PIXEL_PNG, 'image/png'),
    uploaded(user, root.sessionId, 'brief.pdf', pdfBytes(1)),
    uploaded(user, root.sessionId, 'notes.txt', NOTES),
  ]);
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const before = root.taken.length;
  await dispatch({
    userId: user,
    sessionId: root.sessionId,
    text: `owner ${tag}`,
    imageIds: [image],
    fileIds: [pdf, notes],
    attach: hubAttachOf,
  });
  expect(idsOf(await withIds(root, before))).toEqual([image, pdf, notes]);
  return { image, pdf, notes };
};

const countsOf = async (
  user: number,
): Promise<{ sessions: number; images: number; files: number }> => {
  const { sequelize } = await import('../database/models');
  const count = async (table: string): Promise<number> => {
    const [row] = await sequelize.query<{ total: string }>(
      `SELECT count(*) AS "total" FROM "${table}" WHERE "userId" = $1`,
      { bind: [user], type: QueryTypes.SELECT },
    );
    return Number(row?.total);
  };
  return {
    sessions: await count('sessions'),
    images: await count('sessionImages'),
    files: await count('sessionFiles'),
  };
};

const transcriptOf = async (user: number, sessionId: string) => {
  const answer = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/messages`);
  expect(answer.status).toBe(200);
  return v.parse(TranscriptSchema, answer.json).messages;
};

const LIVENESS_LIMIT_MS = 30_000;

// The transcript's user messages of a session that carry exactly `carries` images and files, once the
// stub has stored them and every link has landed: a message's images and its files are linked by two
// statements, so a read between them finds the images with no files yet.
const attachedIn = async (
  user: number,
  sessionId: string,
  wanted: number,
  carries: { images: number; files: number },
) => {
  const startedAt = performance.now();
  for (;;) {
    const found = (await transcriptOf(user, sessionId)).flatMap((entry) =>
      entry.type === 'message' &&
      (entry.images?.length ?? 0) === carries.images &&
      (entry.files?.length ?? 0) === carries.files
        ? [entry]
        : [],
    );
    if (found.length >= wanted) return found;
    if (performance.now() - startedAt > LIVENESS_LIMIT_MS) {
      throw new Error(
        `the transcript never showed ${wanted} message(s) carrying ${carries.images} image(s) and ${carries.files} file(s) in ${LIVENESS_LIMIT_MS} ms`,
      );
    }
    await Bun.sleep(5);
  }
};

// The transcript's messages carrying the file, once the stub has stored the one it took: the stub
// lists a message as taken before it stores it, so a read made at that moment can find none.
const storedCarrying = async (user: number, sessionId: string, fileId: string | undefined) => {
  for (;;) {
    const carried = (await transcriptOf(user, sessionId)).flatMap((entry) =>
      entry.type === 'message' && entry.files?.some(({ id }) => id === fileId) ? [entry] : [],
    );
    if (carried.length > 0) return carried;
    await Bun.sleep(5);
  }
};

// Root's dispatch_agent for a new Lead session in the chain's project.
const dispatchNew = async (
  chain: Chain,
  text: string,
  attachmentIds: Array<string>,
  agent: 'lead' | 'outsider' = 'lead',
) =>
  toolsOf(chain.root)('dispatch_agent', {
    agentId: chain.agents[agent],
    projectId: chain.project,
    text,
    attachmentIds,
  });

// The ids Root may not pass, with what is wrong with each and the words its refusal must hold: an
// upload still waiting in the composer, a file of another session of the same user, an id that
// does not exist, one that is not an id, one bad id among good ones, and nine ids.
const unpassable = async (
  chain: Chain,
): Promise<Array<{ what: string; ids: Array<string>; names: string }>> => {
  const sent = await ownerSends(chain, 'refused');
  const unsent = await uploaded(chain.user, chain.root.sessionId, 'later.txt', NOTES);
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const leadFile = await uploaded(chain.user, chain.lead.sessionId, 'lead.txt', NOTES);
  await dispatch({
    userId: chain.user,
    sessionId: chain.lead.sessionId,
    text: 'for lead',
    fileIds: [leadFile],
    attach: hubAttachOf,
  });
  await withIds(chain.lead, 0);
  const missing = crypto.randomUUID();
  return [
    { what: 'an unsent upload', ids: [unsent], names: unsent },
    { what: 'another session’s file', ids: [leadFile], names: leadFile },
    { what: 'a missing id', ids: [missing], names: missing },
    { what: 'a malformed id', ids: ['not-an-id'], names: 'not-an-id' },
    { what: 'one bad id among good ones', ids: [sent.pdf, unsent, sent.notes], names: unsent },
    {
      what: 'nine ids',
      ids: Array.from({ length: ATTACHMENTS_PER_MESSAGE + 1 }, () => crypto.randomUUID()),
      names: `at most ${ATTACHMENTS_PER_MESSAGE}`,
    },
  ];
};

describe('dispatch_agent attachmentIds: who may pass what to whom', () => {
  // High tier (authorization: the owner's attachments are data of one session of one user). Bug
  // caught, one id each: an upload still waiting in the composer passed (the owner never sent it);
  // another session's attachment passed (the id alone granted it); an id that does not exist or is
  // not an id answering a 500 or a bare database error, or silently dropped so the agent is told
  // nothing; nine ids accepted; and in every case a session started anyway, or a copy of the valid
  // ids left behind (all or nothing).
  test('a new agent: refuses an unsent upload, another session’s file, a missing and a malformed id and nine ids, starting and copying nothing', async () => {
    const chain = await chainOf(h, 'da1');
    const refused = await unpassable(chain);
    const before = await countsOf(chain.user);
    for (const { what, ids, names } of refused) {
      const answer = await dispatchNew(chain, 'GATE da1-new', ids);
      expect(answer.isError, what).toBe(true);
      expect(textOf(answer), what).toContain(names);
    }
    expect(await countsOf(chain.user)).toEqual(before);
    expect(runs.filter((run) => run.prompt === 'GATE da1-new')).toEqual([]);
  });

  // High tier (authorization). Bug caught: the follow-up path copying before it checked the ids, or
  // sending the message without its attachments when one is refused.
  test('a follow-up: refuses the same ids, copying nothing and sending nothing', async () => {
    const chain = await chainOf(h, 'da1f');
    const refused = await unpassable(chain);
    const before = await countsOf(chain.user);
    const leadBefore = chain.lead.taken.length;
    for (const { what, ids, names } of refused) {
      const answer = await toolsOf(chain.root)('dispatch_agent', {
        sessionId: chain.lead.sessionId,
        text: 'again',
        attachmentIds: ids,
      });
      expect(answer.isError, what).toBe(true);
      expect(textOf(answer), what).toContain(names);
    }
    expect(await countsOf(chain.user)).toEqual(before);
    expect(chain.lead.taken).toHaveLength(leadBefore);
  });

  // High tier (authorization: one user's data never reaches another's). Bug caught: another user's
  // sent image or file passed because its id was known (the copy statement not scoped to the
  // caller's user), or its refusal differing from a missing id's.
  test('refuses another user’s image and file, copying nothing', async () => {
    const chain = await chainOf(h, 'da1u');
    const other = await chainOf(h, 'da1v');
    const otherSent = await ownerSends(other, 'da1v');
    const before = await countsOf(chain.user);
    for (const id of [otherSent.image, otherSent.pdf]) {
      const answer = await dispatchNew(chain, 'GATE da1u-new', [id]);
      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toContain(id);
    }
    expect(await countsOf(chain.user)).toEqual(before);
    expect(await countsOf(other.user)).toMatchObject({ images: 1, files: 2 });
  });

  // High tier (authorization). Bug caught: an attachment passed to an agent the caller has no
  // delegate line to, or to a session it did not start, because only the ids were checked: the
  // attachment would reach a session the caller may not message.
  test('passes nothing to an agent without a delegate line, or to a session the caller did not start', async () => {
    const chain = await chainOf(h, 'da2');
    const sent = await ownerSends(chain, 'da2');
    const before = await countsOf(chain.user);
    const toOutsider = await dispatchNew(chain, 'GATE da2-out', [sent.pdf], 'outsider');
    expect(toOutsider.isError).toBe(true);
    const toGrandchild = await toolsOf(chain.root)('dispatch_agent', {
      sessionId: chain.asker.sessionId,
      text: 'hello',
      attachmentIds: [sent.pdf],
    });
    expect(toGrandchild.isError).toBe(true);
    expect(textOf(toGrandchild)).toContain('No such session');
    expect(await countsOf(chain.user)).toEqual(before);
    expect(chain.asker.taken).toHaveLength(1);
    expect(runs.filter((run) => run.prompt === 'GATE da2-out')).toEqual([]);
  });
});

describe('a hand-over that fails after the copies were made', () => {
  // The files and images of `sessionId` no message holds: the unsent copies it was handed.
  const unsentIn = async (sessionId: string): Promise<Array<string>> => {
    const { sequelize } = await import('../database/models');
    const ids: Array<string> = [];
    for (const table of ['sessionImages', 'sessionFiles']) {
      const rows = await sequelize.query<{ id: string }>(
        `SELECT "id" FROM "${table}" WHERE "sessionId" = $1 AND "messageId" IS NULL`,
        { bind: [sessionId], type: QueryTypes.SELECT },
      );
      ids.push(...rows.map(({ id }) => id));
    }
    return ids;
  };

  // High tier (data integrity: the copies are the owner's data). Bug caught: a dispatch whose
  // hand-over fails before its message took the copies leaving them in the target session as
  // unsent uploads nothing can send or show again (discardingOnFailure); or deleting a copy that a
  // message already carries, whose bytes the agent was given. The hand-over is stubbed to fail: no
  // real hand-over fails between the copy and the message on demand (the turn's start fails only
  // after the message was told, when the copies are the message's).
  test('deletes the unsent copies and keeps the ones a message carries, and fails as the hand-over did', async () => {
    const chain = await chainOf(h, 'da8');
    const sent = await ownerSends(chain, 'da8');
    const { copyAttachments, discardingOnFailure } = await import('../modules/images/pass');
    const { sequelize } = await import('../database/models');
    const target = chain.lead.sessionId;
    const copyOf = async (ids: Array<string>) =>
      copyAttachments({
        userId: chain.user,
        fromSessionId: chain.root.sessionId,
        toSessionId: target,
        senderAgentName: 'Root',
        ids,
        kinds: 'both',
      });
    const copies = await copyOf([sent.image, sent.pdf, sent.notes]);
    expect((await unsentIn(target)).sort()).toEqual([...copies.imageIds, ...copies.fileIds].sort());

    // one copy was taken by a message before the failure
    const [taken = ''] = copies.fileIds;
    await sequelize.query(
      `UPDATE "sessionFiles" SET "messageId" = $2, "position" = 0 WHERE "id" = $1`,
      {
        bind: [taken, crypto.randomUUID()],
      },
    );
    const failure = new Error('the hand-over failed');
    const attempt = discardingOnFailure(
      { userId: chain.user, sessionId: target, copies },
      async () => Promise.reject(failure),
    );
    expect(attempt).rejects.toBe(failure);
    await attempt.catch(() => undefined);
    expect(await unsentIn(target)).toEqual([]);
    const kept = await h.api(chain.user, 'GET', `/api/v1/sessions/${target}/files`);
    expect((kept.json['files'] as Array<{ id: string }>).map(({ id }) => id)).toEqual([taken]);

    // a hand-over that succeeds discards nothing
    const second = await copyOf([sent.pdf]);
    await discardingOnFailure({ userId: chain.user, sessionId: target, copies: second }, async () =>
      Promise.resolve(),
    );
    expect(await unsentIn(target)).toEqual(second.fileIds);
  });
});

describe('a message linking its attachments while they are copied on', () => {
  const linkWaitsOnALock = async (): Promise<boolean> => {
    const { sequelize } = await import('../database/models');
    const waiting = await sequelize.query(
      `SELECT 1 FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'
         AND query LIKE 'UPDATE "sessionFiles" AS "i"%'`,
      { type: QueryTypes.SELECT },
    );
    return waiting.length > 0;
  };

  const firstOf = async (
    isLinked: () => boolean,
    isWaiting: () => Promise<boolean>,
  ): Promise<string> => {
    for (;;) {
      if (isLinked()) return 'linked while the copy was open';
      if (await isWaiting()) return 'waiting on the copy for a lock';
      await Bun.sleep(5);
    }
  };

  test('High: data integrity, a file link taking FOR UPDATE on files a copy holds a key share on, deadlocks (40P01) with the copy or waits for it', async () => {
    const chain = await chainOf(h, 'da9');
    const { copyAttachments } = await import('../modules/images/pass');
    const { linkAttachments } = await import('../modules/images/send');
    const { sequelize } = await import('../database/models');
    const sentIn = crypto.randomUUID();
    const originals = [
      await uploaded(chain.user, chain.root.sessionId, 'brief.pdf', pdfBytes(1)),
      await uploaded(chain.user, chain.root.sessionId, 'notes.txt', NOTES),
    ];
    await Promise.all(
      originals.map(async (id, position) =>
        sequelize.query(
          `UPDATE "sessionFiles" SET "messageId" = $2, "position" = $3 WHERE "id" = $1`,
          {
            bind: [id, sentIn, position],
          },
        ),
      ),
    );
    const held = originals.map((id) => ({ id, messageId: sentIn }));
    const files = held.map(({ id, messageId }) => ({
      fileId: id,
      name: id,
      kind: 'text' as const,
      data: '',
      links: [messageId],
    }));
    const copying = await sequelize.transaction({ autocommit: false });
    let linked: Promise<void> = Promise.resolve();
    try {
      await copyAttachments({
        userId: chain.user,
        fromSessionId: chain.root.sessionId,
        toSessionId: chain.lead.sessionId,
        senderAgentName: 'Root',
        ids: originals,
        kinds: 'files',
        transaction: copying,
      });
      let linkDone = false;
      linked = new Promise<void>((resolve) => {
        linkAttachments(
          chain.root.sessionId,
          crypto.randomUUID(),
          { images: [], files },
          {
            image: () => undefined,
            file: () => {
              linkDone = true;
              resolve();
            },
          },
        );
      });
      const outcome = await firstOf(
        () => linkDone,
        () => linkWaitsOnALock(),
      );
      expect(outcome).toBe('linked while the copy was open');
    } finally {
      await copying.commit();
      await linked;
    }
  });
});

describe('what the dispatched agent is given', () => {
  // Medium tier. Bug caught: the attachments not delivered to a new agent in its first turn, in
  // any form (an image not an image block, a PDF not a document, a text file not an <attachment>
  // block); the ids block naming the sender's ids (a copy the agent cannot pass on, or an id of
  // the sender's session); the copies not in the target session's file and image lists (no chips
  // after a reload); the ids block shown as the owner's words; the sender's own attachments lost.
  test('a new agent gets the image, the PDF and the text file as the owner would give them, as copies of its own', async () => {
    const chain = await chainOf(h, 'da3');
    const sent = await ownerSends(chain, 'da3');
    const targetId = dispatched(
      await dispatchNew(chain, 'GATE da3-new look at these', [sent.image, sent.pdf, sent.notes]),
    );
    const target = await until(() => runs.find((run) => run.sessionId === targetId));
    const opening = await until(() => target.taken[0]);
    const copies = idsOf(opening) ?? [];
    expect(copies).toHaveLength(3);
    const [copyImage = '', copyPdf = '', copyNotes = ''] = copies;
    for (const id of copies) expect([sent.image, sent.pdf, sent.notes]).not.toContain(id);

    const [imageBlock, documentBlock, notesBlock, idsBlock, wordsBlock, ...rest] =
      blocksOf(opening);
    expect(rest).toEqual([]);
    expect(imageBlock).toEqual({
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: Buffer.from(ONE_PIXEL_PNG).toString('base64'),
      },
    });
    expect(documentBlock).toMatchObject({
      type: 'document',
      title: 'brief.pdf',
      source: { type: 'base64', media_type: 'application/pdf' },
    });
    expect(notesBlock).toEqual({
      type: 'text',
      text: '<attachment name="notes.txt" kind="text">\ncode,word\n7431,pelican\n\n</attachment>',
    });
    expect(idsBlock).toEqual({
      type: 'text',
      text: `<attachments>\nimage id="${copyImage}"\nfile id="${copyPdf}" name="brief.pdf" kind="pdf"\nfile id="${copyNotes}" name="notes.txt" kind="text"\n</attachments>`,
    });
    expect(String(wordsBlock?.['text'])).toContain('GATE da3-new look at these');

    // the target's chat: the chips on its first message, the ids block not among its words
    const [message] = await attachedIn(chain.user, targetId, 1, { images: 1, files: 2 });
    expect(message?.images?.map(({ id }) => id)).toEqual([copyImage]);
    expect(message?.files?.map(({ id, name }) => [id, name])).toEqual([
      [copyPdf, 'brief.pdf'],
      [copyNotes, 'notes.txt'],
    ]);
    expect(message?.text).not.toContain('<attachments>');
    expect(message?.text).toContain('GATE da3-new look at these');
    const listed = await h.api(chain.user, 'GET', `/api/v1/sessions/${targetId}/files`);
    expect((listed.json['files'] as Array<{ id: string }>).map(({ id }) => id)).toEqual([
      copyPdf,
      copyNotes,
    ]);
    // the sender keeps its own
    const kept = await h.api(chain.user, 'GET', `/api/v1/sessions/${chain.root.sessionId}/files`);
    expect((kept.json['files'] as Array<{ id: string }>).map(({ id }) => id).sort()).toEqual(
      [sent.pdf, sent.notes].sort(),
    );
  });

  // Medium tier. Bug caught: the follow-up path not carrying them (only a new session did), the
  // attachment landing in the next turn instead of the running one, or merged with the wrong
  // message.
  test('a follow-up to a running agent carries them in its turn', async () => {
    const chain = await chainOf(h, 'da4');
    const sent = await ownerSends(chain, 'da4');
    const before = chain.lead.taken.length;
    const answer = await toolsOf(chain.root)('dispatch_agent', {
      sessionId: chain.lead.sessionId,
      text: 'read the brief',
      attachmentIds: [sent.pdf, sent.notes],
    });
    expect(answer.isError).toBeUndefined();
    const message = await withIds(chain.lead, before);
    const copies = idsOf(message) ?? [];
    expect(copies).toHaveLength(2);
    expect(blocksOf(message).map((block) => block.type)).toEqual([
      'document',
      'text',
      'text',
      'text',
    ]);
    const [chip] = await attachedIn(chain.user, chain.lead.sessionId, 1, { images: 0, files: 2 });
    expect(chip?.files?.map(({ id }) => id)).toEqual(copies);
  });

  // High tier (data integrity: the copy is the receiver's own). Bug caught: the copy linked to the
  // sender's row, so deleting the sender's session (which cascades its attachments) takes the
  // receiver's chip and bytes with it.
  test('keeps the copies and their bytes when the sender’s session is deleted', async () => {
    const chain = await chainOf(h, 'da5');
    const sent = await ownerSends(chain, 'da5');
    const targetId = dispatched(await dispatchNew(chain, 'GATE da5-new', [sent.image, sent.notes]));
    const target = await until(() => runs.find((run) => run.sessionId === targetId));
    const [copyImage, copyNotes] = idsOf(await until(() => target.taken[0])) ?? [];
    // Root's run ends before its session goes, as a sender's does in forward-image.test.ts: a run
    // whose session is deleted under it fails its next store write and never ends
    release('da5-r');
    await until(() => (chain.root.finished ? true : undefined));
    const { default: Session } = await import('../database/models/Session');
    expect(await Session.destroy({ where: { id: chain.root.sessionId, userId: chain.user } })).toBe(
      1,
    );

    const served = await fetch(`${mediaUrl}/images/${copyImage}`, {
      headers: { 'x-test-user': String(chain.user), origin: TEST_ORIGIN },
    });
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer()).equals(Buffer.from(ONE_PIXEL_PNG))).toBe(true);
    const file = await fetch(`${mediaUrl}/files/${copyNotes}`, {
      headers: { 'x-test-user': String(chain.user), origin: TEST_ORIGIN },
    });
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).equals(Buffer.from(NOTES))).toBe(true);
  });
});

// Passes `ids` of `from`'s session to the session of `to`, which `from` dispatched, and answers the
// ids the copies have there, as `to` reads them in its ids block.
const passDown = async (from: Run, to: Run, ids: Array<string>): Promise<Array<string>> => {
  const before = to.taken.length;
  const answer = await toolsOf(from)('dispatch_agent', {
    sessionId: to.sessionId,
    text: 'pass it on',
    attachmentIds: ids,
  });
  expect(answer.isError).toBeUndefined();
  return idsOf(await withIds(to, before)) ?? [];
};

// Root got the owner's image, PDF and text file and passed them down to Lead and on to Asker.
const relayed = async (tag: string) => {
  const chain = await chainOf(h, tag);
  const sent = await ownerSends(chain, tag);
  const leadIds = await passDown(chain.root, chain.lead, [sent.image, sent.pdf, sent.notes]);
  const askerIds = await passDown(chain.lead, chain.asker, leadIds);
  const [askerImage = '', askerPdf = '', askerNotes = ''] = askerIds;
  return { chain, sent, askerImage, askerPdf, askerNotes };
};

describe('forward_file up the chain', () => {
  // Medium tier with the High-tier edge of who sees what: the hop up is the dispatcher's or the
  // owner's, not the other. Bug caught, one each: "owner" delivered to the dispatcher (or the
  // reverse); the hub message not naming the sending agent and session or the new file id; the file
  // not a document block in the receiver's turn, or its chip missing from the receiver's reload;
  // the receiver's ids block naming the sender's id; the sender's own file lost.
  test('lands in the dispatcher’s and the owner’s chat as a tagged hub message with the file under it', async () => {
    const { chain, askerPdf } = await relayed('da6');
    const { user, root, lead, asker } = chain;
    const leadBefore = lead.taken.length;
    const rootBefore = root.taken.length;
    const toLead = await toolsOf(asker)('forward_file', { fileId: askerPdf, to: 'dispatcher' });
    const toRoot = await toolsOf(asker)('forward_file', { fileId: askerPdf, to: 'owner' });
    expect(toLead.isError).toBeUndefined();
    expect(toRoot.isError).toBeUndefined();

    for (const [target, before, answer] of [
      [lead, leadBefore, toLead],
      [root, rootBefore, toRoot],
    ] as const) {
      const message = await until(() =>
        target.taken
          .slice(before)
          .find((taken) =>
            textBlocksOf(taken).some((text) => text.includes('forwarded you a file')),
          ),
      );
      const [copyId] = idsOf(message) ?? [];
      expect(copyId).toBeDefined();
      expect(copyId).not.toBe(askerPdf);
      expect(textOf(answer)).toContain(`It is file ${copyId} there.`);
      expect(blocksOf(message).map((block) => block.type)).toEqual(['document', 'text', 'text']);
      expect(blocksOf(message)[0]).toMatchObject({ type: 'document', title: 'brief.pdf' });
      expect(textBlocksOf(message).join('\n')).toContain(
        `The agent Asker (session ${asker.sessionId}) forwarded you a file (file ${copyId})`,
      );
      const carried = await storedCarrying(user, target.sessionId, copyId);
      expect(carried).toHaveLength(1);
      expect(carried[0]).toMatchObject({
        fromHub: true,
        from: { kind: 'session', sessionId: asker.sessionId },
      });
    }
    // the sender keeps its file
    const kept = await h.api(user, 'GET', `/api/v1/sessions/${asker.sessionId}/files`);
    expect((kept.json['files'] as Array<{ id: string }>).some(({ id }) => id === askerPdf)).toBe(
      true,
    );
  });

  // High tier (authorization: the id is not a grant). Bug caught, one each: an image forwarded
  // through the file tool; another session's file, or one never sent, forwarded by its id; an id
  // that does not exist accepted; the top of the chain forwarding to nobody or to itself; any of
  // these leaving a copy or a message behind.
  test('refuses an image, another session’s file, an unsent one, a missing id, and the top of the chain, copying nothing', async () => {
    const { chain, sent, askerImage } = await relayed('da7');
    const { user, root, asker } = chain;
    const unsent = await uploaded(user, asker.sessionId, 'later.txt', NOTES);
    const before = await countsOf(user);
    const rootBefore = root.taken.length;

    const refused: Array<[string, Run, string, 'dispatcher' | 'owner']> = [
      ['an image', asker, askerImage, 'dispatcher'],
      ['another session’s file', asker, sent.pdf, 'dispatcher'],
      ['an unsent upload', asker, unsent, 'owner'],
      ['a missing id', asker, crypto.randomUUID(), 'owner'],
      ['a malformed id', asker, 'not-an-id', 'dispatcher'],
    ];
    for (const [what, run, fileId, to] of refused) {
      const answer = await toolsOf(run)('forward_file', { fileId, to });
      expect(answer.isError, what).toBe(true);
      expect(textOf(answer), what).toContain('not in your session');
    }
    // Root has no dispatcher and is the owner's chat
    const noDispatcher = await toolsOf(root)('forward_file', {
      fileId: sent.pdf,
      to: 'dispatcher',
    });
    expect(noDispatcher.isError).toBe(true);
    expect(textOf(noDispatcher)).toContain('No agent dispatched you');
    expect(textOf(noDispatcher)).toContain('sees its files in this chat');
    expect(textOf(noDispatcher)).not.toContain('image');
    const ownerChat = await toolsOf(root)('forward_file', { fileId: sent.pdf, to: 'owner' });
    expect(ownerChat.isError).toBe(true);
    expect(textOf(ownerChat)).toContain("You are the owner's chat");
    expect(textOf(ownerChat)).toContain('sees its files here');
    expect(textOf(ownerChat)).not.toContain('image');

    expect(await countsOf(user)).toEqual(before);
    expect(root.taken).toHaveLength(rootBefore);
  });
});

describe('consult_agent attachmentIds', () => {
  // High tier (data integrity and authorization: the owner's files reach a read-only consultant
  // with no project). Bug caught: the consult path dropping attachments (a new question or a
  // follow-up), a copy written to disk where a consultant with no project has none to read (path
  // set), the ids block missing so the consultant cannot say which it read, or the chips missing
  // from the consultant's reload.
  test('a new question and a follow-up reach a consultant with no project as blocks, with the bytes in the database', async () => {
    const chain = await chainOf(h, 'ca1', { consultant: true });
    const sent = await ownerSends(chain, 'ca1');
    const call = toolsOf(chain.root);
    const consultantId = dispatched(
      await call('consult_agent', {
        agentId: chain.agents.consultant,
        text: 'read these',
        attachmentIds: [sent.image, sent.pdf, sent.notes],
      }),
    );
    const consultant = await until(() => runs.find((run) => run.sessionId === consultantId));
    const opening = await until(() => consultant.taken[0]);
    const copies = idsOf(opening) ?? [];
    expect(copies).toHaveLength(3);
    for (const id of copies) expect([sent.image, sent.pdf, sent.notes]).not.toContain(id);
    expect(blocksOf(opening).map((block) => block.type)).toEqual([
      'image',
      'document',
      'text',
      'text',
      'text',
    ]);
    expect(blocksOf(opening)[2]).toEqual({
      type: 'text',
      text: '<attachment name="notes.txt" kind="text">\ncode,word\n7431,pelican\n\n</attachment>',
    });
    expect(textBlocksOf(opening).join('\n')).toContain('read these');

    const { sequelize } = await import('../database/models');
    const onDisk = await sequelize.query<{ path: string | null }>(
      `SELECT "path" FROM "sessionFiles" WHERE "sessionId" = $1 UNION ALL
       SELECT "path" FROM "sessionImages" WHERE "sessionId" = $1`,
      { bind: [consultantId], type: QueryTypes.SELECT },
    );
    expect(onDisk).toHaveLength(3);
    expect(onDisk.every(({ path }) => path === null)).toBe(true);
    const [chips] = await attachedIn(chain.user, consultantId, 1, { images: 1, files: 2 });
    expect(chips?.images).toHaveLength(1);
    expect(chips?.files).toHaveLength(2);

    // a follow-up by sessionId carries its own; the first turn has ended, so the consultant resumes
    const followUp = await call('consult_agent', {
      sessionId: consultantId,
      text: 'and this one',
      attachmentIds: [sent.pdf],
    });
    expect(followUp.isError).toBeUndefined();
    const resumed = await until(() =>
      runs.find((run) => run.sessionId === consultantId && run !== consultant),
    );
    const second = await until(() => resumed.taken[0]);
    expect(idsOf(second)).toHaveLength(1);
    expect(blocksOf(second).map((block) => block.type)).toEqual(['document', 'text', 'text']);
  });

  // High tier (authorization). Bug caught: a consult that starts the consultant, or leaves copies,
  // before a bad id refuses it; or another user's or another session's attachment, or an unsent
  // upload, passed because its id was known.
  test('refuses what dispatch_agent refuses, starting, copying and sending nothing', async () => {
    const chain = await chainOf(h, 'ca2', { consultant: true });
    const other = await chainOf(h, 'ca2o');
    const otherSent = await ownerSends(other, 'ca2o');
    const refused = [
      ...(await unpassable(chain)),
      {
        what: 'another user’s file',
        ids: [otherSent.pdf],
        names: otherSent.pdf,
      },
    ];
    // a consultant of this chain to follow up on, made with nothing attached
    const consultantId = dispatched(
      await toolsOf(chain.root)('consult_agent', {
        agentId: chain.agents.consultant,
        text: 'first',
      }),
    );
    await until(() => runs.find((run) => run.sessionId === consultantId));
    const before = await countsOf(chain.user);
    const consultantRuns = runs.filter((run) => run.sessionId === consultantId).length;
    for (const { what, ids, names } of refused) {
      for (const target of [{ agentId: chain.agents.consultant }, { sessionId: consultantId }]) {
        const answer = await toolsOf(chain.root)('consult_agent', {
          ...target,
          text: 'never sent',
          attachmentIds: ids,
        });
        expect(answer.isError, what).toBe(true);
        expect(textOf(answer), what).toContain(names);
      }
    }
    // valid ids, but no consult line to the agent, and a session that is no consultant of Root's
    const sent = await ownerSends(chain, 'ca2s');
    const sentCounts = await countsOf(chain.user);
    for (const target of [
      { agentId: chain.agents.outsider },
      { sessionId: chain.lead.sessionId },
    ]) {
      const answer = await toolsOf(chain.root)('consult_agent', {
        ...target,
        text: 'never sent',
        attachmentIds: [sent.pdf],
      });
      expect(answer.isError).toBe(true);
    }
    expect(await countsOf(chain.user)).toEqual(sentCounts);
    expect(await countsOf(chain.user)).toMatchObject({ sessions: before.sessions });
    expect(runs.filter((run) => run.sessionId === consultantId)).toHaveLength(consultantRuns);
    expect(runs.some((run) => run.prompt.includes('never sent'))).toBe(false);
  });
});

describe('ask_agent and answer_agent attachmentIds', () => {
  // The question id in the hub message a session took.
  const questionIdIn = (message: Taken): string => {
    const id = /questionId ([0-9a-f-]{36})/.exec(textBlocksOf(message).join('\n'))?.[1];
    if (id === undefined) throw new Error('the message holds no question');
    return id;
  };

  // The tool call of Asker's ask_agent, started and not awaited: the call blocks until its answer.
  const asking = (chain: Chain, attachmentIds: Array<string>) =>
    toolsOf(chain.asker)('ask_agent', { text: 'which of these?', attachmentIds });

  // High tier for the flow of owner data between two agents, both ways. Bug caught: the question's
  // attachments missing from the dispatcher's turn, or sent only when no wait heard the question;
  // the answer's attachments missing from the asker's turn; the receiver's ids block naming the
  // sender's ids (so it could not pass them on); a copy left unsent after delivery.
  test('a question and its answer each carry attachments as blocks to the other agent', async () => {
    const { chain, askerPdf, askerNotes } = await relayed('aa1');
    const leadBefore = chain.lead.taken.length;
    const asked = asking(chain, [askerPdf, askerNotes]);
    const question = await withIds(chain.lead, leadBefore);
    const [leadPdf = '', leadNotes = ''] = idsOf(question) ?? [];
    expect([leadPdf, leadNotes]).not.toContain(askerPdf);
    expect(blocksOf(question).map((block) => block.type)).toEqual([
      'document',
      'text',
      'text',
      'text',
    ]);
    expect(textBlocksOf(question).join('\n')).toContain('which of these?');

    // Lead answers with the copy it was given, passing it on
    const askerBefore = chain.asker.taken.length;
    const answered = await toolsOf(chain.lead)('answer_agent', {
      questionId: questionIdIn(question),
      text: 'the notes',
      attachmentIds: [leadNotes],
    });
    expect(answered.isError).toBeUndefined();
    expect(textOf(await asked)).toBe('the notes');
    const reply = await withIds(chain.asker, askerBefore);
    expect(idsOf(reply)).toHaveLength(1);
    expect(idsOf(reply)).not.toContain(leadNotes);
    expect(blocksOf(reply).map((block) => block.type)).toEqual(['text', 'text', 'text']);
    expect(textBlocksOf(reply).join('\n')).toContain(
      `The agent Lead (session ${chain.lead.sessionId}) sent images or files with its answer`,
    );
    const [copyId] = idsOf(reply) ?? [];
    const carried = await storedCarrying(chain.user, chain.asker.sessionId, copyId);
    expect(carried).toHaveLength(1);
  });

  // High tier (authorization). Bug caught, ask_agent: a question opened, or a message or copy sent,
  // before a bad id refused it, so the asker's retry fails with "you already have a question open".
  test('ask_agent refuses what dispatch_agent refuses, opening no question and sending nothing', async () => {
    const { chain, askerPdf } = await relayed('aa2');
    const other = await chainOf(h, 'aa2o');
    const otherSent = await ownerSends(other, 'aa2o');
    const refused = [
      ...(await unpassable(chain)),
      { what: 'another user’s file', ids: [otherSent.pdf], names: otherSent.pdf },
    ];
    const before = await countsOf(chain.user);
    const leadBefore = chain.lead.taken.length;
    for (const { what, ids, names } of refused) {
      const answer = await asking(chain, ids);
      expect(answer.isError, what).toBe(true);
      expect(textOf(answer), what).toContain(names);
    }
    expect(await countsOf(chain.user)).toEqual(before);
    expect(chain.lead.taken).toHaveLength(leadBefore);
    // no question is open: the next ask goes through
    const asked = asking(chain, [askerPdf]);
    const question = await withIds(chain.lead, leadBefore);
    await toolsOf(chain.lead)('answer_agent', { questionId: questionIdIn(question), text: 'ok' });
    expect(textOf(await asked)).toBe('ok');
  });

  // High tier (authorization). Bug caught, answer_agent: a bad id refusing after the answer was
  // given (the asker carries on without what the answerer meant to send), or leaving a copy or a
  // message in the asker's session.
  test('answer_agent refuses what dispatch_agent refuses, leaving the question open and sending nothing', async () => {
    const { chain, askerPdf } = await relayed('aa3');
    const other = await chainOf(h, 'aa3o');
    const otherSent = await ownerSends(other, 'aa3o');
    const leadBefore = chain.lead.taken.length;
    const asked = asking(chain, [askerPdf]);
    const questionId = questionIdIn(await withIds(chain.lead, leadBefore));
    // Lead's own file is Lead's to pass, so the case of a file in Lead's session is left out
    const refused = [
      ...(await unpassable(chain)).filter(({ what }) => what !== 'another session’s file'),
      { what: 'another user’s file', ids: [otherSent.pdf], names: otherSent.pdf },
    ];
    const before = await countsOf(chain.user);
    const askerBefore = chain.asker.taken.length;
    for (const { what, ids, names } of refused) {
      const answer = await toolsOf(chain.lead)('answer_agent', {
        questionId,
        text: 'never delivered',
        attachmentIds: ids,
      });
      expect(answer.isError, what).toBe(true);
      expect(textOf(answer), what).toContain(names);
    }
    expect(await countsOf(chain.user)).toEqual(before);
    expect(chain.asker.taken).toHaveLength(askerBefore);
    // the question is still open and the asker is still waiting
    const answered = await toolsOf(chain.lead)('answer_agent', { questionId, text: 'plain' });
    expect(answered.isError).toBeUndefined();
    expect(textOf(await asked)).toBe('plain');
  });

  // High tier (data integrity: the owner's files must reach whoever answers). Bug caught: the
  // answerer handed off while a question with attachments is open, and the successor, which is
  // given the question again (handOff.ts), reads its text without them.
  test('a question that carried attachments reaches the answerer’s successor with them', async () => {
    const { chain, askerPdf } = await relayed('aa4');
    const leadBefore = chain.lead.taken.length;
    const asked = asking(chain, [askerPdf]);
    const questionId = questionIdIn(await withIds(chain.lead, leadBefore));
    const { handOffSession } = await import('../modules/sessions/handOff');
    const successor = await handOffSession(chain.user, chain.lead.sessionId, {
      state: 'a question is open',
      remaining: 'answer it',
      traps: 'none',
    });
    // the successor's first run may end before the question reaches it, which then starts another
    const questionRun = await until(() =>
      runs.find(
        (run) =>
          run.sessionId === successor.id &&
          run.taken.some((message) =>
            textBlocksOf(message).some((text) => text.includes(`questionId ${questionId}`)),
          ),
      ),
    );
    const put = questionRun.taken.find((message) =>
      textBlocksOf(message).some((text) => text.includes(`questionId ${questionId}`)),
    );
    if (put === undefined) throw new Error('the successor took no question');
    expect(idsOf(put)).toHaveLength(1);
    expect(blocksOf(put).map((block) => block.type)).toContain('document');
    const answered = await toolsOf(questionRun)('answer_agent', { questionId, text: 'done' });
    expect(answered.isError).toBeUndefined();
    expect(textOf(await asked)).toBe('done');
  });

  // High tier (authorization, data integrity). Bug caught: ask_agent copying the attachments before
  // it noticed a question is already open, leaving copies in the dispatcher's session; answer_agent
  // copying for a question that is gone (withdrawn or never asked of the caller).
  test('a second question while one is open, and an answer to a question that is gone, copy and send nothing', async () => {
    const { chain, askerPdf } = await relayed('aa5');
    const leadBefore = chain.lead.taken.length;
    const asked = asking(chain, [askerPdf]);
    const question = await withIds(chain.lead, leadBefore);
    const questionId = questionIdIn(question);
    const [leadPdf = ''] = idsOf(question) ?? [];
    const before = await countsOf(chain.user);
    const leadTaken = chain.lead.taken.length;

    const second = await asking(chain, [askerPdf]);
    expect(second.isError).toBe(true);
    expect(textOf(second)).toContain('you already have a question open');
    const gone = await toolsOf(chain.lead)('answer_agent', {
      questionId: crypto.randomUUID(),
      text: 'nobody asked',
      attachmentIds: [leadPdf],
    });
    expect(gone.isError).toBe(true);
    expect(textOf(gone)).toContain('no open question');
    expect(await countsOf(chain.user)).toEqual(before);
    expect(chain.lead.taken).toHaveLength(leadTaken);

    await toolsOf(chain.lead)('answer_agent', { questionId, text: 'ok' });
    expect(textOf(await asked)).toBe('ok');
  });
});

describe('attachments across a hand-off chain', () => {
  // Lead (session A) holds the owner's image, PDF and text file, passed down by Root, and is handed
  // off twice: A -> B -> C.
  const handedOffTwice = async (tag: string) => {
    const chain = await chainOf(h, tag);
    const sent = await ownerSends(chain, tag);
    const leadIds = await passDown(chain.root, chain.lead, [sent.image, sent.pdf, sent.notes]);
    const { handOffSession } = await import('../modules/sessions/handOff');
    const handoff = { state: 'files held', remaining: 'pass them on', traps: 'none' };
    const first = await handOffSession(chain.user, chain.lead.sessionId, handoff);
    const second = await handOffSession(chain.user, first.id, handoff);
    const runOf = async (sessionId: string): Promise<Run> =>
      until(() => runs.find((run) => run.sessionId === sessionId));
    return { chain, leadIds, first: await runOf(first.id), last: await runOf(second.id) };
  };

  // High tier (data integrity: the owner's uploads must survive a hand-off). Bug caught: the ids a
  // predecessor held refused with "not in your session" in its successor, or only in the first
  // successor and not the second; the successor's first message not naming the ids it inherits, so
  // it cannot know they exist. forward_image takes only what an agent shared or was forwarded
  // (images/forward.ts), which the passed-down image is.
  test('a chain of 3: the third session passes on the first one’s image and file by their ids, and the first successor is told them', async () => {
    const { chain, leadIds, first, last } = await handedOffTwice('ho1');
    const [leadImage = '', leadPdf = ''] = leadIds;

    const told = first.taken.flatMap(textBlocksOf).join('\n');
    expect(told).toContain('Attachments carried from your predecessors');
    expect(told).toContain(`- shot.png (image, ${leadImage})`);
    expect(told).toContain(`- brief.pdf (pdf, ${leadPdf})`);

    const askerBefore = chain.asker.taken.length;
    const passed = await toolsOf(last)('dispatch_agent', {
      sessionId: chain.asker.sessionId,
      text: 'from the third session',
      attachmentIds: [leadImage, leadPdf],
    });
    expect(passed.isError).toBeUndefined();
    expect(idsOf(await withIds(chain.asker, askerBefore))).toHaveLength(2);

    const rootBefore = chain.root.taken.length;
    const file = await toolsOf(last)('forward_file', { fileId: leadPdf, to: 'dispatcher' });
    const image = await toolsOf(last)('forward_image', { imageId: leadImage, to: 'dispatcher' });
    expect(file.isError).toBeUndefined();
    expect(image.isError).toBeUndefined();
    await until(() => (chain.root.taken.length >= rootBefore + 2 ? true : undefined));
  });

  // High tier (authorization: nothing leaves the chain or the user). Bug caught: the chain check
  // granting an id to a session that merely shares a parent or child with the chain, to a session
  // the chain dispatched, or to another user's session that knows the id.
  test('the same ids stay refused in a dispatched agent’s session, in a sibling’s and in another user’s, copying nothing', async () => {
    const { chain, leadIds } = await handedOffTwice('ho2');
    const [leadImage = '', leadPdf = ''] = leadIds;
    const other = await chainOf(h, 'ho2o');
    const siblingId = dispatched(
      await toolsOf(chain.root)('dispatch_agent', {
        agentId: chain.agents.lead,
        projectId: chain.project,
        text: 'GATE ho2-sibling',
      }),
    );
    const siblingRun = await until(() => runs.find((run) => run.sessionId === siblingId));
    const before = await countsOf(chain.user);
    const otherBefore = await countsOf(other.user);

    for (const [what, run] of [
      ['a dispatched agent', chain.asker],
      ['a sibling', siblingRun],
      ['another user', other.lead],
    ] as const) {
      const file = await toolsOf(run)('forward_file', { fileId: leadPdf, to: 'dispatcher' });
      expect(file.isError, what).toBe(true);
      expect(textOf(file), what).toContain('not in your session');
      const image = await toolsOf(run)('forward_image', { imageId: leadImage, to: 'dispatcher' });
      expect(image.isError, what).toBe(true);
      expect(textOf(image), what).toContain('not in your session');
    }
    for (const [what, run, agentId, projectId] of [
      ['a sibling', siblingRun, chain.agents.lead, chain.project],
      ['another user', other.root, other.agents.lead, other.project],
    ] as const) {
      const passed = await toolsOf(run)('dispatch_agent', {
        agentId,
        projectId,
        text: 'GATE ho2-refused',
        attachmentIds: [leadImage, leadPdf],
      });
      expect(passed.isError, what).toBe(true);
    }
    expect(await countsOf(chain.user)).toEqual(before);
    expect(await countsOf(other.user)).toEqual(otherBefore);
  });
});
