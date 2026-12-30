import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { OUTSIDE_COMMENT_MAX, OUTSIDE_MARK_POINTS_MAX, authorHash, writeInboxFile } from './inbox';
import type { ParseResult } from './inbox';
import { isRecord } from './isRecord';
import { identityOfFile } from './author';
import { LINK_ID_PATTERN, isMarkShape } from './snapshot';
import type { MarkShape } from './snapshot';

const EVENTS_PER_AUTHOR_MAX = 400;
const EVENTS_PER_LINK_MAX = 1000;
const EVENTS_READ_MAX = 1500;

const markEventKinds = ['edit', 'delete', 'undelete'] as const;
export type MarkEventKind = (typeof markEventKinds)[number];

export interface MarkEvent {
  format: 1;
  id: string;
  kind: MarkEventKind;
  linkId: string;
  email: string | null;
  guestId: string | null;
  target: string;
  comment: string | null;
  shape: MarkShape | null;
  createdAt: string;
}

const MARK_ID_SOURCE = '[0-9a-f]{16}-[A-Za-z0-9_-]{22}';
const MARK_ID_PATTERN = new RegExp(`^${MARK_ID_SOURCE}$`, 'u');
const EVENT_FILE = new RegExp(`^(?<id>${MARK_ID_SOURCE})\\.event\\.json$`, 'u');

export const eventIdOf = (fileName: string): string | null =>
  EVENT_FILE.exec(fileName)?.groups?.['id'] ?? null;

export interface MarkEdit {
  comment: string | null;
  shape: MarkShape | null;
}

export const parseMarkEdit = (value: unknown): ParseResult<MarkEdit> => {
  if (!isRecord(value)) return { ok: false, reason: 'The body must be a JSON object' };
  const extra = Object.keys(value).find((key) => key !== 'comment' && key !== 'shape');
  if (extra !== undefined) return { ok: false, reason: `Unknown field ${JSON.stringify(extra)}` };
  const { comment, shape } = value;
  if (comment === undefined && shape === undefined) {
    return { ok: false, reason: 'Give a comment, a shape or both' };
  }
  if (
    comment !== undefined &&
    (typeof comment !== 'string' || comment.length > OUTSIDE_COMMENT_MAX)
  ) {
    return {
      ok: false,
      reason: `comment must be text of at most ${OUTSIDE_COMMENT_MAX} characters`,
    };
  }
  if (shape !== undefined && !isMarkShape(shape)) {
    return { ok: false, reason: 'shape must be a circle, arrow, freehand or pin with points' };
  }
  if (shape !== undefined && shape.points.length > OUTSIDE_MARK_POINTS_MAX) {
    return { ok: false, reason: `shape has at most ${OUTSIDE_MARK_POINTS_MAX} points` };
  }
  return { ok: true, value: { comment: comment ?? null, shape: shape ?? null } };
};

export const parseMarkEvent = (text: string): ParseResult<MarkEvent> => {
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'not JSON' };
  }
  if (!isRecord(value) || value['format'] !== 1) return { ok: false, reason: 'not an event' };
  const { id, kind, linkId, target, createdAt } = value;
  if (typeof id !== 'string' || !MARK_ID_PATTERN.test(id)) return { ok: false, reason: 'bad id' };
  if (!markEventKinds.some((known) => known === kind)) return { ok: false, reason: 'bad kind' };
  if (typeof linkId !== 'string' || !LINK_ID_PATTERN.test(linkId)) {
    return { ok: false, reason: 'bad linkId' };
  }
  const author = identityOfFile(value, false);
  if (author === null) return { ok: false, reason: 'bad author' };
  if (typeof target !== 'string' || !MARK_ID_PATTERN.test(target)) {
    return { ok: false, reason: 'bad target' };
  }
  if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
    return { ok: false, reason: 'bad createdAt' };
  }
  const edit =
    kind === 'edit'
      ? parseMarkEdit({
          ...(value['comment'] === null ? {} : { comment: value['comment'] }),
          ...(value['shape'] === null ? {} : { shape: value['shape'] }),
        })
      : ({ ok: true, value: { comment: null, shape: null } } as const);
  if (!edit.ok) return edit;
  return {
    ok: true,
    value: {
      format: 1,
      id,
      kind: kind as MarkEventKind,
      linkId,
      email: author.email,
      guestId: author.guestId,
      target,
      comment: edit.value.comment,
      shape: edit.value.shape,
      createdAt,
    },
  };
};

const eventNames = async (folder: string): Promise<Array<string>> => {
  try {
    return (await readdir(folder)).filter((name) => eventIdOf(name) !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
};

export type StoreEventResult = { ok: true; id: string } | { ok: false; full: 'author' | 'link' };

export const storeMarkEvent = async (
  inboxDirectory: string,
  event: Omit<MarkEvent, 'id'>,
): Promise<StoreEventResult> => {
  const folder = join(inboxDirectory, event.linkId);
  const names = await eventNames(folder);
  if (names.length >= EVENTS_PER_LINK_MAX) return { ok: false, full: 'link' };
  const prefix = authorHash(event);
  if (names.filter((name) => name.startsWith(`${prefix}-`)).length >= EVENTS_PER_AUTHOR_MAX) {
    return { ok: false, full: 'author' };
  }
  const id = `${prefix}-${randomBytes(16).toString('base64url')}`;
  await writeInboxFile(folder, `${id}.event.json`, JSON.stringify({ ...event, id }));
  return { ok: true, id };
};

export const readMarkEvents = async (
  inboxDirectory: string,
  linkId: string,
): Promise<Array<MarkEvent>> => {
  const folder = join(inboxDirectory, linkId);
  const names = (await eventNames(folder)).slice(0, EVENTS_READ_MAX);
  const read = await Promise.all(
    names.map(async (name) => {
      try {
        const parsed = parseMarkEvent(await readFile(join(folder, name), 'utf8'));
        return parsed.ok &&
          parsed.value.linkId === linkId &&
          name === `${parsed.value.id}.event.json`
          ? [parsed.value]
          : [];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    }),
  );
  return read
    .flat()
    .sort(
      (first, second) =>
        Date.parse(first.createdAt) - Date.parse(second.createdAt) ||
        first.id.localeCompare(second.id),
    );
};
