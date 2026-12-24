import { readFile, readdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { Op } from 'sequelize';
import { parseSubmission, submissionIdOf } from '../../../../hub-share/inbox';
import type { Submission } from '../../../../hub-share/inbox';
import { eventIdOf, parseMarkEvent } from '../../../../hub-share/markEvents';
import type { MarkEvent } from '../../../../hub-share/markEvents';
import ArtifactMark from '../../../database/models/ArtifactMark';
import ArtifactMarkEdit from '../../../database/models/ArtifactMarkEdit';
import ArtifactShare from '../../../database/models/ArtifactShare';
import { keepWatching, watchFolder } from '../../eventWork';
import { createOutsideMark } from '../marks';
import { applyOutsideEvent } from './events';
import { refreshOutsideNumbers } from './refreshOutsideNumbers';
import { LINK_ID_PATTERN } from '../../../../hub-share/snapshot';

const SETTLE_MS = 200;

const inboxRoot = (): string => {
  const root = resolve(Bun.env['SHARE_INBOX_ROOT'] ?? '/share-inbox');
  if (!isAbsolute(root) || root === '/') {
    throw new Error('SHARE_INBOX_ROOT must be an absolute path other than the filesystem root');
  }
  return root;
};

const skipped = new Set<string>();

const errorCodeText = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException).code ?? '';
  if (code === 'EACCES' || code === 'EPERM') {
    return 'the hub is not allowed to read the inbox folder';
  }
  if (code === 'ENOTDIR') return 'the inbox is not a folder';
  return `an unexpected error (${code === '' ? 'no error code' : code}); see the hub log`;
};

interface InboxNames {
  marks: Array<string>;
  events: Array<string>;
}

const listInbox = async (linkId: string): Promise<InboxNames> => {
  try {
    const names = await readdir(join(inboxRoot(), linkId));
    return {
      marks: names.map(submissionIdOf).filter((id): id is string => id !== null),
      events: names.map(eventIdOf).filter((id): id is string => id !== null),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { marks: [], events: [] };
    throw error;
  }
};

const skip = (key: string, reason: string): void => {
  skipped.add(key);
  console.error(`Skipped the outside mark ${key}: ${reason}`);
};

type Pending =
  { kind: 'mark'; id: string; value: Submission } | { kind: 'event'; id: string; value: MarkEvent };

const readInboxFile = async (share: ArtifactShare, fileName: string): Promise<string | null> => {
  try {
    return await readFile(join(inboxRoot(), share.linkId, fileName), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};

const readPending = async (
  share: ArtifactShare,
  id: string,
  kind: Pending['kind'],
): Promise<Pending | null> => {
  const key = `${share.linkId}/${id}`;
  const text = await readInboxFile(share, kind === 'mark' ? `${id}.json` : `${id}.event.json`);
  if (text === null) return null;
  const parsed = kind === 'mark' ? parseSubmission(text) : parseMarkEvent(text);
  if (!parsed.ok) {
    skip(key, parsed.reason);
    return null;
  }
  const { value } = parsed;
  if (value.id !== id || value.linkId !== share.linkId) {
    skip(key, 'its id or link does not match its file');
    return null;
  }
  if (value.email === null && share.access !== 'public') {
    skip(key, 'a guest can mark only a public share');
    return null;
  }
  if (value.email !== null && share.access === 'email' && !share.emails.includes(value.email)) {
    skip(key, `${value.email} is not on the share's list`);
    return null;
  }
  return kind === 'mark'
    ? { kind, id, value: value as Submission }
    : { kind, id, value: value as MarkEvent };
};

const takeInMark = async (share: ArtifactShare, value: Submission): Promise<void> => {
  const key = `${share.linkId}/${value.id}`;
  const saved = await createOutsideMark({
    userId: share.userId,
    artifactId: share.artifactId,
    shareId: share.id,
    submissionId: value.id,
    authorEmail: value.email,
    authorName: value.guestName,
    guestId: value.guestId,
    frameId: value.frameId,
    version: value.version,
    shape: value.shape,
    comment: value.comment,
    elementSelector: value.elementSelector,
    elementSnippet: value.elementSnippet,
    createdAt: new Date(value.createdAt),
  });
  if (!saved.ok) skip(key, saved.error.message);
};

const takeInEvent = async (share: ArtifactShare, value: MarkEvent): Promise<void> => {
  const outcome = await applyOutsideEvent(share, value);
  if (outcome === 'unknown') {
    skip(`${share.linkId}/${value.id}`, 'its mark is not on the hub');
  }
};

const recordIntakeError = async (share: ArtifactShare, error: string | null): Promise<void> => {
  if (share.lastIntakeError === error) return;
  await ArtifactShare.update({ lastIntakeError: error }, { where: { id: share.id } });
};

const takenIds = async (share: ArtifactShare): Promise<Set<string>> => {
  const [marks, events] = await Promise.all([
    ArtifactMark.findAll({ attributes: ['submissionId'], where: { shareId: share.id } }),
    ArtifactMarkEdit.findAll({ attributes: ['submissionId'], where: { shareId: share.id } }),
  ]);
  return new Set(
    [...marks, ...events].flatMap((row) => (row.submissionId === null ? [] : [row.submissionId])),
  );
};

const byTime = (first: Pending, second: Pending): number =>
  Date.parse(first.value.createdAt) - Date.parse(second.value.createdAt) ||
  Number(first.kind === 'event') - Number(second.kind === 'event') ||
  first.id.localeCompare(second.id);

const intakeOne = async (share: ArtifactShare): Promise<void> => {
  let names: InboxNames = { marks: [], events: [] };
  try {
    names = await listInbox(share.linkId);
  } catch (error) {
    console.error(`Reading the inbox of share ${share.id} failed`, error);
    await recordIntakeError(share, `The share's inbox could not be read: ${errorCodeText(error)}`);
    return;
  }
  const taken = await takenIds(share);
  const waiting = (id: string): boolean => !taken.has(id) && !skipped.has(`${share.linkId}/${id}`);
  try {
    const read = await Promise.all([
      ...names.marks.filter(waiting).map(async (id) => readPending(share, id, 'mark')),
      ...names.events.filter(waiting).map(async (id) => readPending(share, id, 'event')),
    ]);
    const pending = read.filter((item): item is Pending => item !== null).toSorted(byTime);
    for (const item of pending) {
      if (item.kind === 'mark') await takeInMark(share, item.value);
      else await takeInEvent(share, item.value);
    }
    await refreshOutsideNumbers(share);
  } catch (error) {
    console.error(`Taking in the outside marks of share ${share.id} failed`, error);
    await recordIntakeError(
      share,
      `An outside mark could not be taken in: ${errorCodeText(error)}`,
    );
    return;
  }
  await recordIntakeError(share, null);
};

export interface IntakeScope {
  userId?: number;
  artifactId?: string;
  shareId?: string;
}

let queue: Promise<unknown> = Promise.resolve();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const intakeNow = async (scope: IntakeScope): Promise<Array<string>> => {
  if (scope.artifactId !== undefined && !UUID.test(scope.artifactId)) return [];
  const shares = await ArtifactShare.findAll({
    where: {
      ...(scope.shareId === undefined ? { revokedAt: { [Op.is]: null } } : { id: scope.shareId }),
      ...(scope.artifactId === undefined ? {} : { artifactId: scope.artifactId }),
      ...(scope.userId === undefined ? {} : { userId: scope.userId }),
    },
  });
  const problems: Array<string> = [];
  for (const share of shares) {
    if (!LINK_ID_PATTERN.test(share.linkId)) continue;
    await intakeOne(share);
    const fresh = await ArtifactShare.findByPk(share.id, { attributes: ['lastIntakeError'] });
    const problem = fresh?.lastIntakeError ?? null;
    if (problem !== null) problems.push(problem);
  }
  return problems;
};

export const takeInOutsideMarks = async (scope: IntakeScope = {}): Promise<Array<string>> => {
  const run = queue.then(async () => intakeNow(scope));
  queue = run.catch(() => undefined);
  try {
    return await run;
  } catch (error) {
    console.error('Taking in outside marks failed', error);
    return ['Outside marks could not be taken in; see the hub log'];
  }
};

export const startOutsideMarkIntake = (): (() => void) => {
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  const takeInSoon = (): void => {
    if (settleTimer !== null) return;
    settleTimer = setTimeout(() => {
      settleTimer = null;
      takeInOutsideMarks().catch(() => undefined);
    }, SETTLE_MS);
    settleTimer.unref();
  };
  const stopWatching = keepWatching(
    'The outside marks intake',
    async (handlers) => watchFolder(inboxRoot(), { recursive: true })(handlers),
    takeInSoon,
  );
  takeInOutsideMarks().catch(() => undefined);
  return () => {
    stopWatching();
    if (settleTimer !== null) clearTimeout(settleTimer);
    settleTimer = null;
  };
};
