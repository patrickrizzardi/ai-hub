import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Secret from '../../database/models/Secret';
import ServiceEnvEntry from '../../database/models/ServiceEnvEntry';
import { lockProjectEnv } from './projectEnvNames';
import {
  EnvNameSchema,
  ExpiresAtSchema,
  PlainSchema,
  SecretImportSchema,
  SecretNameSchema,
  SecretValueSchema,
} from '../../../shared/validation/Secret';
import type { SecretImport, SecretImportResult } from '../../../shared/validation/Secret';
import { recordEvents } from './events';
import type { EventInput } from './events';
import {
  eventOf,
  findOwnProject,
  guarded,
  insertSecret,
  plainRow,
  replaceValue,
  secretViews,
  setPlain,
} from './store';
import type { SecretRow } from './store';

/*
 * POST /api/v1/secrets/import: the variables of a .env file the browser parsed, into one project
 * (shared/validation/Secret.ts SecretImportSchema). Every item is judged on its own and the answer
 * says, in the order sent, which were created, which replaced a value, and why each other one was
 * rejected; the accepted ones are written in one transaction with the project's secrets locked, so
 * the import lands whole or, on a database failure, not at all. Each accepted item writes an
 * 'imported' line, all with the same time. A replace that also switches a variable between plain
 * and secret writes that switch's own line too ('made-plain' or 'made-secret', store.ts setPlain),
 * after the import's lines, so the import's lines stay together in the log.
 *
 * A rejection never quotes the value: its reason is one of the schemas' fixed messages.
 */

type Item = SecretImport['items'][number];

type Judged =
  | { reject: string }
  | {
      create: {
        envName: string;
        name: string;
        value: string;
        expiresAt: Date | null;
        plain: boolean;
      };
    }
  | { replace: { secret: Secret; value: string; plain: boolean | undefined } };

interface Seen {
  byEnv: Map<string, Secret>;
  // the project's variables that come from a service attachment, which no typed secret may take
  serviceNames: Set<string>;
  names: Set<string>;
  envNames: Set<string>;
}

interface Applied {
  envName: string;
  status: 'created' | 'replaced';
  row: SecretRow;
  imported: EventInput;
  // the switch between plain and secret a replace made, if it made one
  flipped: EventInput | null;
}

const firstIssue = (issues: ReadonlyArray<v.BaseIssue<unknown>>): string =>
  issues[0]?.message ?? 'Invalid';

const judgeCreate = (
  item: Item,
  fields: { envName: string; value: string; plain: boolean | undefined },
  seen: Seen,
): Judged => {
  if (seen.byEnv.has(fields.envName)) {
    return { reject: 'Already saved in this project; choose replace to overwrite it' };
  }
  if (item.name === undefined) return { reject: 'Needs a friendly name' };
  const name = v.safeParse(SecretNameSchema, item.name);
  if (!name.success) return { reject: `Name: ${firstIssue(name.issues)}` };
  if (seen.names.has(name.output)) {
    return { reject: 'Another secret in this project already has that name' };
  }
  const expiresAt = v.safeParse(v.optional(ExpiresAtSchema, null), item.expiresAt);
  if (!expiresAt.success) return { reject: `Expiry: ${firstIssue(expiresAt.issues)}` };
  seen.names.add(name.output);
  return {
    create: {
      envName: fields.envName,
      name: name.output,
      value: fields.value,
      expiresAt: expiresAt.output,
      plain: fields.plain ?? false,
    },
  };
};

const judge = (item: Item, seen: Seen): Judged => {
  const envName = v.safeParse(EnvNameSchema, item.envName);
  if (!envName.success) return { reject: firstIssue(envName.issues) };
  if (seen.envNames.has(envName.output)) {
    return { reject: 'Listed more than once; only the first was used' };
  }
  seen.envNames.add(envName.output);
  if (seen.serviceNames.has(envName.output)) {
    return {
      reject:
        "A service attachment's variable has this name; rename it on the project's Credentials tab, or pick another name",
    };
  }
  const value = v.safeParse(SecretValueSchema, item.value);
  if (!value.success) return { reject: `Value: ${firstIssue(value.issues)}` };
  const plain = v.safeParse(v.optional(PlainSchema), item.plain);
  if (!plain.success) return { reject: `Plain: ${firstIssue(plain.issues)}` };
  const fields = { envName: envName.output, value: value.output, plain: plain.output };
  if (item.policy === 'create') return judgeCreate(item, fields, seen);
  const secret = seen.byEnv.get(envName.output);
  if (secret === undefined) {
    return { reject: 'Nothing is saved under this name in this project; choose create' };
  }
  return { replace: { secret, value: value.output, plain: plain.output } };
};

const apply = async (
  transaction: Transaction,
  { userId, projectId, at }: { userId: number; projectId: number; at: Date },
  judged: Judged,
): Promise<Applied> => {
  if ('reject' in judged) throw new Error('A rejected item was applied');
  if ('create' in judged) {
    const created = await insertSecret(transaction, {
      userId,
      kind: 'project',
      projectId,
      ...judged.create,
    });
    const row = plainRow(created);
    return {
      envName: judged.create.envName,
      status: 'created',
      row,
      imported: { ...eventOf(row, 'imported'), at },
      flipped: null,
    };
  }
  const { secret, value, plain } = judged.replace;
  const replaced = await replaceValue(transaction, secret, value);
  const flipped = plain === undefined ? null : await setPlain(transaction, replaced, plain);
  const row = plainRow(replaced);
  return {
    envName: row.envName ?? '',
    status: 'replaced',
    row,
    imported: { ...eventOf(row, 'imported'), at },
    flipped: flipped === null ? null : { ...flipped, at },
  };
};

export const importSecrets = async (
  userId: number,
  input: unknown,
): Promise<Array<SecretImportResult>> => {
  const { projectId, items } = v.parse(SecretImportSchema, input);
  return guarded(async () =>
    sequelize.transaction(async (transaction) => {
      await findOwnProject(userId, projectId, transaction);
      await lockProjectEnv(transaction, projectId);
      const entries = await ServiceEnvEntry.findAll({
        where: { projectId },
        attributes: ['envName'],
        transaction,
      });
      const existing = await Secret.findAll({
        where: { userId, projectId, kind: 'project' },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const seen: Seen = {
        byEnv: new Map(existing.map((secret) => [secret.envName ?? '', secret])),
        serviceNames: new Set(entries.map(({ envName }) => envName)),
        names: new Set(existing.map((secret) => secret.name)),
        envNames: new Set(),
      };
      const at = new Date();
      const outcomes: Array<Applied | { envName: string; reason: string }> = [];
      for (const item of items) {
        const judged = judge(item, seen);
        outcomes.push(
          'reject' in judged
            ? { envName: item.envName, reason: judged.reject }
            : await apply(transaction, { userId, projectId, at }, judged),
        );
      }
      const applied = outcomes.filter((outcome): outcome is Applied => 'row' in outcome);
      // the 'imported' lines first, then any switch between plain and secret
      await recordEvents(transaction, userId, [
        ...applied.map(({ imported }) => imported),
        ...applied.flatMap(({ flipped }) => (flipped === null ? [] : [flipped])),
      ]);
      const views = await secretViews(
        userId,
        applied.map(({ row }) => row),
        transaction,
      );
      return outcomes.map((outcome): SecretImportResult => {
        if (!('row' in outcome)) {
          return { envName: outcome.envName, status: 'rejected', reason: outcome.reason };
        }
        const secret = views[applied.indexOf(outcome)];
        if (secret === undefined) throw new Error('An imported secret had no view');
        return { envName: outcome.envName, status: outcome.status, secret };
      });
    }),
  );
};
