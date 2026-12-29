import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { authorKeyOf, identityOfFile } from './author';
import type { Identity } from './author';
import { LINK_ID_PATTERN, isMarkShape } from './snapshot';
import type { MarkShape } from './snapshot';

export const OUTSIDE_MARK_POINTS_MAX = 500;
export const OUTSIDE_COMMENT_MAX = 5000;
export const OUTSIDE_SELECTOR_MAX = 1000;
export const OUTSIDE_SNIPPET_MAX = 200;
export const SUBMISSIONS_PER_AUTHOR_MAX = 200;
export const SUBMISSIONS_PER_LINK_MAX = 500;
const SUBMISSIONS_READ_MAX = 500;

export interface Submission extends Identity {
  format: 1;
  id: string;
  linkId: string;
  frameId: string;
  version: number;
  shape: MarkShape;
  comment: string;
  elementSelector: string | null;
  elementSnippet: string | null;
  createdAt: string;
}

const SUBMISSION_ID_PATTERN = /^[0-9a-f]{16}-[A-Za-z0-9_-]{22}$/u;
const SUBMISSION_FILE = /^(?<id>[0-9a-f]{16}-[A-Za-z0-9_-]{22})\.json$/u;

const submissionFileName = (id: string): string => `${id}.json`;

export const submissionIdOf = (fileName: string): string | null =>
  SUBMISSION_FILE.exec(fileName)?.groups?.['id'] ?? null;

export const authorHash = (author: Pick<Identity, 'email' | 'guestId'>): string =>
  createHash('sha256').update(authorKeyOf(author)).digest('hex').slice(0, 16);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const optionalText = (value: unknown, max: number): string | null | undefined => {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && value.length <= max ? value : undefined;
};

export type ParseResult<Value> = { ok: true; value: Value } | { ok: false; reason: string };

export interface SubmittedMark {
  frame: number;
  shape: MarkShape;
  comment: string;
  elementSelector: string | null;
  elementSnippet: string | null;
  guestName: string | null;
}

export const parseSubmittedMark = (value: unknown): ParseResult<SubmittedMark> => {
  if (!isRecord(value)) return { ok: false, reason: 'The body must be a JSON object' };
  const extra = Object.keys(value).find(
    (key) =>
      !['frame', 'shape', 'comment', 'elementSelector', 'elementSnippet', 'guestName'].includes(
        key,
      ),
  );
  if (extra !== undefined) return { ok: false, reason: `Unknown field ${JSON.stringify(extra)}` };
  const { frame, shape } = value;
  if (typeof frame !== 'number' || !Number.isInteger(frame) || frame < 1 || frame > 999) {
    return { ok: false, reason: 'frame must be a frame number from 1' };
  }
  if (!isMarkShape(shape)) {
    return { ok: false, reason: 'shape must be a circle, arrow, freehand or pin with points' };
  }
  if (shape.points.length > OUTSIDE_MARK_POINTS_MAX) {
    return { ok: false, reason: `shape has at most ${OUTSIDE_MARK_POINTS_MAX} points` };
  }
  const comment = value['comment'] ?? '';
  if (typeof comment !== 'string' || comment.length > OUTSIDE_COMMENT_MAX) {
    return {
      ok: false,
      reason: `comment must be text of at most ${OUTSIDE_COMMENT_MAX} characters`,
    };
  }
  const elementSelector = optionalText(value['elementSelector'], OUTSIDE_SELECTOR_MAX);
  if (elementSelector === undefined) {
    return {
      ok: false,
      reason: `elementSelector must be text of at most ${OUTSIDE_SELECTOR_MAX} characters`,
    };
  }
  const rawSnippet = value['elementSnippet'];
  if (rawSnippet !== undefined && rawSnippet !== null && typeof rawSnippet !== 'string') {
    return { ok: false, reason: 'elementSnippet must be text' };
  }
  const elementSnippet =
    typeof rawSnippet === 'string' ? rawSnippet.trim().slice(0, OUTSIDE_SNIPPET_MAX) : null;
  const guestName = value['guestName'] ?? null;
  if (guestName !== null && typeof guestName !== 'string') {
    return { ok: false, reason: 'guestName must be text' };
  }
  return {
    ok: true,
    value: { frame, shape, comment, elementSelector, elementSnippet, guestName },
  };
};

export const parseSubmission = (text: string): ParseResult<Submission> => {
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'not JSON' };
  }
  if (!isRecord(value) || value['format'] !== 1) return { ok: false, reason: 'not a submission' };
  const { id, linkId, frameId, version, createdAt } = value;
  if (typeof id !== 'string' || !SUBMISSION_ID_PATTERN.test(id)) {
    return { ok: false, reason: 'bad id' };
  }
  if (typeof linkId !== 'string' || !LINK_ID_PATTERN.test(linkId)) {
    return { ok: false, reason: 'bad linkId' };
  }
  const identity = identityOfFile(value, true);
  if (identity === null) return { ok: false, reason: 'bad author' };
  if (typeof frameId !== 'string' || frameId === '') return { ok: false, reason: 'bad frameId' };
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return { ok: false, reason: 'bad version' };
  }
  if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
    return { ok: false, reason: 'bad createdAt' };
  }
  const mark = parseSubmittedMark({
    frame: 1,
    shape: value['shape'],
    comment: value['comment'],
    elementSelector: value['elementSelector'],
    elementSnippet: value['elementSnippet'],
  });
  if (!mark.ok) return mark;
  return {
    ok: true,
    value: {
      format: 1,
      id,
      linkId,
      ...identity,
      frameId,
      version,
      shape: mark.value.shape,
      comment: mark.value.comment,
      elementSelector: mark.value.elementSelector,
      elementSnippet: mark.value.elementSnippet,
      createdAt,
    },
  };
};

const FILE_MODE = 0o644;
const FOLDER_MODE = 0o755;
export type StoreResult = { ok: true; id: string } | { ok: false; full: 'author' | 'link' };

const submissionNames = async (folder: string): Promise<Array<string>> => {
  try {
    return (await readdir(folder)).filter((name) => submissionIdOf(name) !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
};

export const writeInboxFile = async (
  folder: string,
  fileName: string,
  text: string,
): Promise<void> => {
  const temporary = join(folder, `.tmp-${randomBytes(8).toString('hex')}`);
  await mkdir(folder, { recursive: true, mode: FOLDER_MODE });
  try {
    await writeFile(temporary, text, { mode: FILE_MODE });
    await rename(temporary, join(folder, fileName));
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
};

export const storeSubmission = async (
  inboxDirectory: string,
  submission: Omit<Submission, 'id'>,
): Promise<StoreResult> => {
  const folder = join(inboxDirectory, submission.linkId);
  const names = await submissionNames(folder);
  if (names.length >= SUBMISSIONS_PER_LINK_MAX) return { ok: false, full: 'link' };
  const prefix = authorHash(submission);
  if (names.filter((name) => name.startsWith(`${prefix}-`)).length >= SUBMISSIONS_PER_AUTHOR_MAX) {
    return { ok: false, full: 'author' };
  }
  const id = `${prefix}-${randomBytes(16).toString('base64url')}`;
  await writeInboxFile(folder, submissionFileName(id), JSON.stringify({ ...submission, id }));
  return { ok: true, id };
};

export const sweepInbox = async (
  inboxDirectory: string,
  snapshotExists: (linkId: string) => Promise<boolean>,
): Promise<number> => {
  let removed = 0;
  for (const name of await readdir(inboxDirectory)) {
    if (!LINK_ID_PATTERN.test(name) || (await snapshotExists(name))) continue;
    await rm(join(inboxDirectory, name), { recursive: true, force: true });
    removed += 1;
  }
  return removed;
};

export const readSubmissions = async (
  inboxDirectory: string,
  linkId: string,
): Promise<Array<Submission>> => {
  const folder = join(inboxDirectory, linkId);
  const names = (await submissionNames(folder)).slice(0, SUBMISSIONS_READ_MAX);
  const read = await Promise.all(
    names.map(async (name) => {
      try {
        const parsed = parseSubmission(await readFile(join(folder, name), 'utf8'));
        return parsed.ok &&
          parsed.value.linkId === linkId &&
          name === submissionFileName(parsed.value.id)
          ? [parsed.value]
          : [];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    }),
  );
  const submissions: Array<Submission> = [];
  for (const found of read) submissions.push(...found);
  return submissions.sort(
    (first, second) =>
      Date.parse(first.createdAt) - Date.parse(second.createdAt) ||
      first.id.localeCompare(second.id),
  );
};
