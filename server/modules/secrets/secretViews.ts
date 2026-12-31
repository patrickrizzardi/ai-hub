import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import Account from '../../database/models/Account';
import Project from '../../database/models/Project';
import type Secret from '../../database/models/Secret';
import type { SecretAttributes } from '../../database/models/Secret';
import type {
  ListedSecretKind,
  SecretKind,
  SecretUser,
  SecretView,
} from '../../../shared/validation/Secret';
import { oneView } from '../oneView';
import { plainValues } from './plainValues';

const DAY_MS = 86_400_000;

export const VIEW_ATTRIBUTES: Array<keyof SecretAttributes> = [
  'id',
  'userId',
  'kind',
  'name',
  'multiline',
  'plain',
  'projectId',
  'envName',
  'expiresAt',
  'lastUsedAt',
  'testedAt',
  'testResult',
  'createdAt',
  'updatedAt',
];

export type SecretRow = Omit<SecretAttributes, 'ciphertext' | 'nonce' | 'keyVersion'>;

export const iso = (date: Date | null): string | null =>
  date === null ? null : date.toISOString();

const listedKind = (kind: SecretKind): ListedSecretKind => {
  if (kind === 'service' || kind === 'server' || kind === 'mcp' || kind === 'webhook') {
    throw new Error(`A ${kind} secret has no view`);
  }
  return kind;
};

export const viewOf = (
  secret: SecretRow,
  usedBy: Array<SecretUser>,
  shown: string | null,
  now: Date = new Date(),
): SecretView => {
  const expiresIn = secret.expiresAt === null ? null : secret.expiresAt.getTime() - now.getTime();
  return {
    id: secret.id,
    kind: listedKind(secret.kind),
    name: secret.name,
    projectId: secret.projectId,
    envName: secret.envName,
    multiline: secret.multiline,
    plain: secret.plain,
    value: secret.plain ? shown : null,
    status: expiresIn !== null && expiresIn <= 0 ? 'expired' : 'saved',
    expiresAt: iso(secret.expiresAt),
    expiresInDays: expiresIn === null ? null : Math.ceil(expiresIn / DAY_MS),
    lastUsedAt: iso(secret.lastUsedAt),
    testedAt: iso(secret.testedAt),
    testResult: secret.testResult,
    usedBy,
    createdAt: secret.createdAt.toISOString(),
    updatedAt: secret.updatedAt.toISOString(),
  };
};

export const githubProjects = async (
  userId: number,
  transaction?: Transaction,
): Promise<Array<SecretUser>> =>
  (
    await Project.findAll({
      where: { userId, githubUrl: { [Op.ne]: null } },
      attributes: ['id', 'name'],
      order: [['name', 'ASC']],
      ...(transaction === undefined ? {} : { transaction }),
    })
  ).map(({ id, name }) => ({ type: 'project' as const, id, name }));

export const secretViews = async (
  userId: number,
  rows: ReadonlyArray<SecretRow>,
  transaction?: Transaction,
): Promise<Array<SecretView>> => {
  const modelIds = rows.filter((row) => row.kind === 'model').map((row) => row.id);
  const accounts =
    modelIds.length === 0
      ? []
      : await Account.findAll({
          where: { userId, secretId: modelIds },
          attributes: ['id', 'name', 'secretId'],
          ...(transaction === undefined ? {} : { transaction }),
        });
  const clones = rows.some((row) => row.kind === 'git')
    ? await githubProjects(userId, transaction)
    : [];
  const values = await plainValues(userId, rows, transaction);
  const now = new Date();
  return rows.map((row) => {
    if (row.kind === 'git') return viewOf(row, clones, null, now);
    const account = accounts.find((candidate) => candidate.secretId === row.id);
    const usedBy: Array<SecretUser> =
      account === undefined ? [] : [{ type: 'account', id: account.id, name: account.name }];
    return viewOf(row, usedBy, values.get(row.id) ?? null, now);
  });
};

export const plainRow = (secret: Secret): SecretRow => {
  const { ciphertext: _c, nonce: _n, keyVersion: _k, ...row } = secret.get({ plain: true });
  return row;
};

export const oneSecretView = async (userId: number, secret: Secret): Promise<SecretView> =>
  oneView(
    async (rows) => secretViews(userId, rows),
    plainRow(secret),
    () => new Error('A secret had no view'),
  );
