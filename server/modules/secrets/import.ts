import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Secret from '../../database/models/Secret';
import ServiceEnvEntry from '../../database/models/ServiceEnvEntry';
import { lockProjectEnv } from './projectEnvNames';
import {
  EnvNameSchema,
  ExpiresAtSchema,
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
  viewOf,
} from './store';

/*
 * POST /api/v1/secrets/import: the variables of a .env file the browser parsed, into one project
 * (shared/validation/Secret.ts SecretImportSchema). Every item is judged on its own and the answer
 * says, in the order sent, which were created, which replaced a value, and why each other one was
 * rejected; the accepted ones are written in one transaction with the project's secrets locked, so
 * the import lands whole or, on a database failure, not at all. Each accepted item writes an
 * 'imported' line, all with the same time.
 *
 * A rejection never quotes the value: its reason is one of the schemas' fixed messages.
 */

type Item = SecretImport['items'][number];

type Judged =
  | { reject: string }
  | { create: { envName: string; name: string; value: string; expiresAt: Date | null } }
  | { replace: { secret: Secret; value: string } };

interface Seen {
  byEnv: Map<string, Secret>;
  // the project's variables that come from a service attachment, which no typed secret may take
  serviceNames: Set<string>;
  names: Set<string>;
  envNames: Set<string>;
}

const firstIssue = (issues: ReadonlyArray<v.BaseIssue<unknown>>): string =>
  issues[0]?.message ?? 'Invalid';

const judgeCreate = (item: Item, envName: string, value: string, seen: Seen): Judged => {
  if (seen.byEnv.has(envName)) {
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
  return { create: { envName, name: name.output, value, expiresAt: expiresAt.output } };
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
  if (item.policy === 'create') return judgeCreate(item, envName.output, value.output, seen);
  const secret = seen.byEnv.get(envName.output);
  if (secret === undefined) {
    return { reject: 'Nothing is saved under this name in this project; choose create' };
  }
  return { replace: { secret, value: value.output } };
};

const apply = async (
  transaction: Transaction,
  { userId, projectId, at }: { userId: number; projectId: number; at: Date },
  judged: Judged,
): Promise<{ result: SecretImportResult; event: EventInput }> => {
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
      result: { envName: judged.create.envName, status: 'created', secret: viewOf(row, []) },
      event: { ...eventOf(row, 'imported'), at },
    };
  }
  const replaced = await replaceValue(transaction, judged.replace.secret, judged.replace.value);
  const row = plainRow(replaced);
  return {
    result: { envName: row.envName ?? '', status: 'replaced', secret: viewOf(row, []) },
    event: { ...eventOf(row, 'imported'), at },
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
      const results: Array<SecretImportResult> = [];
      const events: Array<EventInput> = [];
      for (const item of items) {
        const judged = judge(item, seen);
        if ('reject' in judged) {
          results.push({ envName: item.envName, status: 'rejected', reason: judged.reject });
          continue;
        }
        const { result, event } = await apply(transaction, { userId, projectId, at }, judged);
        results.push(result);
        events.push(event);
      }
      await recordEvents(transaction, userId, events);
      return results;
    }),
  );
};
