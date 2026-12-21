import { readFile, readdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { Op } from 'sequelize';
import { parseSubmission, submissionIdOf } from '../../../../hub-share/inbox';
import ArtifactMark from '../../../database/models/ArtifactMark';
import ArtifactShare from '../../../database/models/ArtifactShare';
import { createOutsideMark } from '../marks';
import { LINK_ID_PATTERN } from '../../../../hub-share/snapshot';

const INTAKE_EVERY_MS = 15_000;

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

const listInbox = async (linkId: string): Promise<Array<string>> => {
  try {
    return (await readdir(join(inboxRoot(), linkId)))
      .map(submissionIdOf)
      .filter((id): id is string => id !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
};

const skip = (key: string, reason: string): void => {
  skipped.add(key);
  console.error(`Skipped the outside mark ${key}: ${reason}`);
};

const takeIn = async (share: ArtifactShare, submissionId: string): Promise<boolean> => {
  const key = `${share.linkId}/${submissionId}`;
  let text = '';
  try {
    text = await readFile(join(inboxRoot(), share.linkId, `${submissionId}.json`), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  const parsed = parseSubmission(text);
  if (!parsed.ok) {
    skip(key, parsed.reason);
    return false;
  }
  const { value } = parsed;
  if (value.id !== submissionId || value.linkId !== share.linkId) {
    skip(key, 'its id or link does not match its file');
    return false;
  }
  if (!share.emails.includes(value.email)) {
    skip(key, `${value.email} is not on the share's list`);
    return false;
  }
  const saved = await createOutsideMark({
    userId: share.userId,
    artifactId: share.artifactId,
    shareId: share.id,
    submissionId,
    authorEmail: value.email,
    frameId: value.frameId,
    version: value.version,
    shape: value.shape,
    comment: value.comment,
    elementSelector: value.elementSelector,
    elementSnippet: value.elementSnippet,
    createdAt: new Date(value.createdAt),
  });
  if (!saved.ok) {
    skip(key, saved.error.message);
    return false;
  }
  return saved.value !== null;
};

const recordIntakeError = async (share: ArtifactShare, error: string | null): Promise<void> => {
  if (share.lastIntakeError === error) return;
  await ArtifactShare.update({ lastIntakeError: error }, { where: { id: share.id } });
};

const intakeOne = async (share: ArtifactShare): Promise<void> => {
  let ids: Array<string> = [];
  try {
    ids = await listInbox(share.linkId);
  } catch (error) {
    console.error(`Reading the inbox of share ${share.id} failed`, error);
    await recordIntakeError(share, `The share's inbox could not be read: ${errorCodeText(error)}`);
    return;
  }
  const taken = new Set(
    (
      await ArtifactMark.findAll({
        attributes: ['submissionId'],
        where: { shareId: share.id },
      })
    ).map((row) => row.submissionId),
  );
  for (const id of ids) {
    if (taken.has(id) || skipped.has(`${share.linkId}/${id}`)) continue;
    try {
      await takeIn(share, id);
    } catch (error) {
      console.error(`Taking in the outside mark ${share.linkId}/${id} failed`, error);
      await recordIntakeError(
        share,
        `An outside mark could not be taken in: ${errorCodeText(error)}`,
      );
      return;
    }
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
      access: 'email',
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

export const startOutsideMarkIntake = (): void => {
  setInterval(() => {
    takeInOutsideMarks().catch(() => undefined);
  }, INTAKE_EVERY_MS).unref();
};
