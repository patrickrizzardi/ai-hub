import { authorKeyOf } from './author';
import { readSubmissions } from './inbox';
import type { MarkWrite } from './marks';
import { fromThisHost, jsonResponse, readBodyText, refused, underWriteLimits } from './marks';
import { parseMarkEdit, readMarkEvents, storeMarkEvent } from './markEvents';
import type { MarkEdit, MarkEvent, MarkEventKind } from './markEvents';
import { foldState, withinUndoWindow } from './markFold';
import type { FoldState } from './markFold';
import { whoOf } from './visitor';

export interface MarkChangeWrite extends MarkWrite {
  kind: MarkEventKind;
  markId: string;
}

const shownOf = (state: FoldState): Record<string, unknown> => ({
  comment: state.comment,
  shape: state.shape,
  editedAt: state.editedAt,
  deleted: state.deleted,
});

const editFrom = async (write: MarkChangeWrite): Promise<MarkEdit | Response> => {
  if (write.kind !== 'edit') return { comment: null, shape: null };
  if (
    !(write.request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')
  ) {
    return refused(415, 'Send the change as application/json');
  }
  const text = await readBodyText(write.request);
  if (text === 'too-large') return refused(413, 'The change is too large');
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    return refused(400, 'The body is not JSON');
  }
  const parsed = parseMarkEdit(body);
  return parsed.ok ? parsed.value : refused(400, parsed.reason);
};

const notAllowed = (write: MarkChangeWrite): Response | null => {
  if (write.snapshot.marks.setting !== 'write') return refused(404, 'This share takes no marks');
  if (!fromThisHost(write.request)) {
    return refused(403, 'Marks can only be changed from the share page');
  }
  return null;
};

const refusalOfChange = (
  kind: MarkEventKind,
  before: FoldState,
  edit: MarkEdit,
  nowMs: number,
): Response | null => {
  if (kind === 'edit' && before.deleted) return refused(409, 'This mark was deleted');
  if (kind === 'edit' && edit.shape !== null && edit.shape.type !== before.shape.type) {
    return refused(400, 'A mark is redrawn with the tool it was drawn with');
  }
  const outsideWindow =
    before.deletedByViewerAtMs === null || !withinUndoWindow(before.deletedByViewerAtMs, nowMs);
  return kind === 'undelete' && before.deleted && outsideWindow
    ? refused(409, 'A deleted mark can be brought back for 10 seconds')
    : null;
};

const stampAfterEarlierEvents = (
  events: ReadonlyArray<MarkEvent>,
  markId: string,
  nowMs: number,
): string => {
  const latestEarlierMs = events
    .filter((event) => event.target === markId)
    .reduce((latest, event) => Math.max(latest, Date.parse(event.createdAt)), -Infinity);
  return new Date(Math.max(nowMs, latestEarlierMs + 1)).toISOString();
};

const alreadyDone = (kind: MarkEventKind, before: FoldState): boolean =>
  (kind === 'delete' && before.deleted) || (kind === 'undelete' && !before.deleted);

export const changeMark = async (write: MarkChangeWrite): Promise<Response> => {
  const { snapshot, visitor, inboxDirectory, nowMs, kind, markId } = write;
  const blocked = notAllowed(write);
  if (blocked !== null) return blocked;
  if (inboxDirectory === null) return refused(503, 'Marks are not set up');
  const author = whoOf(visitor);
  if (!author.ok) return refused(author.status, author.reason);
  const edit = await editFrom(write);
  if (edit instanceof Response) return edit;
  const submissions = await readSubmissions(inboxDirectory, snapshot.linkId);
  const target = submissions.find((submission) => submission.id === markId);
  if (target === undefined || target.version !== snapshot.artifactVersion) {
    return refused(404, 'No such mark');
  }
  if (authorKeyOf(target) !== authorKeyOf(author.who)) {
    return refused(403, 'You can only change your own marks');
  }
  const events = await readMarkEvents(inboxDirectory, snapshot.linkId);
  const overrides = snapshot.marks.outside ?? [];
  const before = foldState(target, events, overrides);
  if (alreadyDone(kind, before)) return jsonResponse(200, { id: markId, ...shownOf(before) });
  const refusedChange = refusalOfChange(kind, before, edit, nowMs);
  if (refusedChange !== null) return refusedChange;
  if (!underWriteLimits(write, author.who)) {
    return refused(429, 'Too many changes in a minute; wait and try again');
  }
  const event: Omit<MarkEvent, 'id'> = {
    format: 1,
    kind,
    linkId: snapshot.linkId,
    email: author.who.email,
    guestId: author.who.guestId,
    target: markId,
    comment: edit.comment,
    shape: edit.shape,
    createdAt: stampAfterEarlierEvents(events, markId, nowMs),
  };
  const stored = await storeMarkEvent(inboxDirectory, event);
  if (!stored.ok) {
    return refused(
      429,
      stored.full === 'author'
        ? 'You have made as many changes as this share takes'
        : 'This share has reached the most changes it takes',
    );
  }
  const after = foldState(target, [...events, { ...event, id: stored.id }], overrides);
  return jsonResponse(200, { id: markId, ...shownOf(after) });
};
