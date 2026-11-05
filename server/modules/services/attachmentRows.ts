import { BaseError, Op, QueryTypes, UniqueConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Project from '../../database/models/Project';
import Secret from '../../database/models/Secret';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceDatabase from '../../database/models/ServiceDatabase';
import ServiceEnvEntry from '../../database/models/ServiceEnvEntry';
import type { AttachmentScope, EnvValueKind } from '../../../shared/validation/ServiceAttachment';
import { lockProjectEnv } from '../secrets/projectEnvNames';
import { createRedactor } from '../secrets/redact';
import type { RedactionEntry } from '../secrets/redact';
import { deleteServiceSecret, insertServiceSecret } from '../secrets/serviceSecrets';
import type { AdminTarget, ServiceDefinition } from './definition';
import { namesOf, ServicesError } from './errors';
import type { ServicesIssue } from './errors';
import type { Instances } from './instances';
import { envNameRefusal } from './names';
import type { TakenNames } from './names';
import type { Registry } from './registry';
import { refuseStart } from './settings';
import type { Refusal } from './settings';

/*
 * The rows of service attachments (migration 74) and what every part of attachments.ts shares:
 * loading an attachment with its databases and variables, the project's taken variable names, the
 * reserved databases of an instance, writing and deleting an attachment's rows, turning a database
 * error into a refusal that holds nothing of the statement, and the lease holders' names.
 */

/*
 * What each part of the attachments is given: the instances, the catalog, and three locks, the
 * project's, the instance's and the attachment's, always taken in that order. The attachment's is
 * the one the start hook takes, and the only one it takes, so a provision of an attachment and its
 * detach never interleave. A start can run while the project's and the instance's are held (an edit,
 * a shared detach and an attach's second ensureRunning start the instance under them), and its hook
 * then waits only for attachment locks; nothing waits for an instance's start while holding the
 * attachment's, so the start always finishes.
 */
export interface AttachmentCtx {
  instances: Instances;
  registry: Registry;
  withProject: <T>(projectId: number, work: () => Promise<T>) => Promise<T>;
  withInstance: <T>(instanceId: number, work: () => Promise<T>) => Promise<T>;
  withAttachment: <T>(attachmentId: number, work: () => Promise<T>) => Promise<T>;
}

/*
 * The holder name of the leases the hub's own work takes (an attach, an edit, a detach of a shared
 * instance's attachment), so the idle timer cannot stop an instance under its statements.
 */
export const WORK_HOLDER = 'services';

export interface Loaded {
  attachment: ServiceAttachment;
  databases: Array<ServiceDatabase>;
  entries: Array<ServiceEnvEntry>;
}

// Which attachments to load: by id, by project, by instance, by owner, or a mix of them.
export type LoadWhere = Partial<
  Record<'id' | 'projectId' | 'instanceId' | 'userId', number | ReadonlyArray<number>>
>;

export const loadAll = async (where: LoadWhere): Promise<Array<Loaded>> => {
  const attachments = await ServiceAttachment.findAll({
    where: Object.fromEntries(
      Object.entries(where).map(([key, value]) => [
        key,
        typeof value === 'number' ? value : [...value],
      ]),
    ),
    order: [['id', 'ASC']],
  });
  if (attachments.length === 0) return [];
  const ids = attachments.map(({ id }) => id);
  const [databases, entries] = await Promise.all([
    ServiceDatabase.findAll({ where: { attachmentId: ids }, order: [['position', 'ASC']] }),
    ServiceEnvEntry.findAll({ where: { attachmentId: ids }, order: [['id', 'ASC']] }),
  ]);
  return attachments.map((attachment) => ({
    attachment,
    databases: databases.filter((row) => row.attachmentId === attachment.id),
    entries: entries.filter((row) => row.attachmentId === attachment.id),
  }));
};

// The project, when it is the user's.
export const ownProject = async (userId: number, projectId: number): Promise<Project> => {
  const project = await Project.findOne({ where: { id: projectId, userId } });
  if (project === null) throw new ServicesError('No such project', 'notFound');
  return project;
};

export const ownAttachment = async (userId: number, id: number): Promise<ServiceAttachment> => {
  const row = await ServiceAttachment.findOne({ where: { id, userId } });
  if (row === null) throw new ServicesError('No such service attachment', 'notFound');
  return row;
};

// The databases of every other attachment on the instance: what a grant there must never reach.
export const reservedOn = async (
  instanceId: number,
  except: number | null,
): Promise<Array<string>> =>
  (
    await ServiceDatabase.findAll({
      where: {
        instanceId,
        ...(except === null ? {} : { attachmentId: { [Op.ne]: except } }),
      },
      attributes: ['name'],
    })
  ).map(({ name }) => name);

// reservedOn, each name with the project that owns it, for a refusal to name.
export const reservedOwnersOn = async (
  instanceId: number,
  except: number | null,
): Promise<Array<{ name: string; project: string }>> => {
  const rows = await ServiceDatabase.findAll({
    where: {
      instanceId,
      ...(except === null ? {} : { attachmentId: { [Op.ne]: except } }),
    },
    attributes: ['name', 'attachmentId'],
  });
  const attachments = await ServiceAttachment.findAll({
    where: { id: [...new Set(rows.map(({ attachmentId }) => attachmentId))] },
    attributes: ['id', 'projectId'],
  });
  const projects = await Project.findAll({
    where: { id: [...new Set(attachments.map(({ projectId }) => projectId))] },
    attributes: ['id', 'name'],
  });
  const projectOf = (attachmentId: number): string => {
    const projectId = attachments.find(({ id }) => id === attachmentId)?.projectId;
    return projects.find(({ id }) => id === projectId)?.name ?? 'another project';
  };
  return rows.map(({ name, attachmentId }) => ({ name, project: projectOf(attachmentId) }));
};

// The passwords as the start's or a launch's redactor takes them.
export const passwordEntries = (
  rows: ReadonlyArray<Loaded>,
  found: ReadonlyMap<number, string>,
  registry: Registry,
): Array<RedactionEntry> =>
  rows.flatMap(({ attachment }) => {
    const value = found.get(attachment.secretId);
    const label = `${registry.find(attachment.service)?.label ?? attachment.service} ${attachment.version} password`;
    return value === undefined ? [] : [{ label, value }];
  });

/*
 * The project's variable names held elsewhere, for envNameRefusal: its typed secrets' (with their
 * friendly names), and its other attachments' (with the service each comes from).
 */
export const takenNames = async (
  projectId: number,
  except: number | null,
  registry: Registry,
  transaction?: Transaction,
): Promise<TakenNames> => {
  const options = transaction === undefined ? {} : { transaction };
  const [secrets, entries] = await Promise.all([
    Secret.findAll({
      where: { projectId, kind: 'project' },
      attributes: ['envName', 'name'],
      ...options,
    }),
    ServiceEnvEntry.findAll({
      where: { projectId, ...(except === null ? {} : { attachmentId: { [Op.ne]: except } }) },
      ...options,
    }),
  ]);
  const attachments = await ServiceAttachment.findAll({
    where: { id: [...new Set(entries.map(({ attachmentId }) => attachmentId))] },
    ...options,
  });
  const labelOf = (attachmentId: number): string => {
    const found = attachments.find(({ id }) => id === attachmentId);
    return found === undefined
      ? 'service'
      : `${registry.find(found.service)?.label ?? found.service} ${found.version}`;
  };
  return {
    secrets: new Map(secrets.map((row) => [row.envName ?? '', row.name])),
    attachments: new Map(entries.map((row) => [row.envName, labelOf(row.attachmentId)])),
  };
};

export interface FieldRefusal {
  path: string;
  refusal: Refusal;
}

const KIND_OF: Partial<Record<Refusal['code'], 'invalid' | 'conflict'>> = {
  databaseNameInvalid: 'invalid',
  envNameInvalid: 'invalid',
  envNameReserved: 'invalid',
  entryFixed: 'invalid',
  databaseNamesOverlap: 'invalid',
  sessionScopeNeedsSession: 'invalid',
};

// A refusal thrown as the ServicesError a route answers with.
export const fail = (refusal: Refusal): ServicesError =>
  new ServicesError(refusal.message, KIND_OF[refusal.code] ?? 'conflict', refusal.code);

// Throws the first refusal, with every refused field in `issues`; returns when there is none.
export const throwRefusals = (refusals: ReadonlyArray<FieldRefusal>): void => {
  const [first] = refusals;
  if (first === undefined) return;
  const issues: Array<ServicesIssue> = refusals.map(({ path, refusal }) => ({
    path,
    message: refusal.message,
  }));
  throw new ServicesError(
    first.refusal.message,
    KIND_OF[first.refusal.code] ?? 'conflict',
    first.refusal.code,
    { issues },
  );
};

// The refusals of names a write would give the project's variables, each at its path.
export const envRefusals = (
  names: ReadonlyArray<{ path: string; envName: string }>,
  taken: TakenNames,
  projectName: string,
): Array<FieldRefusal> => {
  const counted = new Map<string, number>();
  for (const { envName } of names) counted.set(envName, (counted.get(envName) ?? 0) + 1);
  return names.flatMap(({ path, envName }) => {
    const refusal: Refusal | null =
      (counted.get(envName) ?? 0) > 1
        ? { code: 'envNameInvalid', message: `${envName} is given to two variables` }
        : envNameRefusal(envName, taken, projectName);
    return refusal === null ? [] : [{ path, refusal }];
  });
};

/*
 * A database error from a write here, replaced before it leaves: Sequelize's errors carry the
 * statement's parameters, and a secret's ciphertext is among them. A name another writer took
 * meanwhile becomes the refusal the dialog shows.
 */
const UNIQUE_REFUSALS: Readonly<Record<string, Refusal>> = {
  serviceAttachments_project_service_version_key: {
    code: 'alreadyAttached',
    message: 'This project already attaches this service version',
  },
  serviceDatabases_instance_name_key: {
    code: 'databaseNameCollides',
    message: 'Another project took one of these database names on this server meanwhile',
  },
  serviceEnvEntries_project_envName_key: {
    code: 'envNameAttachment',
    message: 'Another attachment of this project has one of these variable names',
  },
};

export const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof BaseError)) throw error;
    const constraint = (error as { parent?: { constraint?: unknown } }).parent?.constraint;
    const known = typeof constraint === 'string' ? UNIQUE_REFUSALS[constraint] : undefined;
    if (error instanceof UniqueConstraintError && known !== undefined) throw fail(known);
    throw new Error(
      `A write of a service attachment failed (${error.name}${typeof constraint === 'string' ? `, ${constraint}` : ''})`,
    );
  }
};

export { namesOf, reasonOf } from './errors';

/*
 * The sentence an answer adds for the databases a failed drop took that are not made again: a
 * project-scoped attachment's scratch databases, or a session-scoped one's copies (which come back
 * empty at their session's next start); '' for none, and a warning when the server could not be
 * read again (null).
 */
export const alsoGoneOf = (scope: AttachmentScope, gone: ReadonlyArray<string> | null): string => {
  if (gone === null) {
    return ' Scratch databases and session copies the drop reached first may be gone too.';
  }
  if (gone.length === 0) return '';
  const names = namesOf(gone.map((name) => `"${name}"`));
  if (scope === 'session') {
    return ` The session copies ${names} are gone; each comes back empty at its session's next start.`;
  }
  return ` The drop also took ${names}, which ${gone.length === 1 ? 'is' : 'are'} not made again.`;
};

// What a statement's error text is scrubbed of before it is thrown or logged: the instance's admin
// password and, when one is held, the attachment's own.
export const scrubberOf = (
  admin: AdminTarget,
  password: string | null,
  label = 'password',
): ((text: string) => string) =>
  createRedactor([
    { label: 'admin password', value: admin.password },
    ...(password === null ? [] : [{ label, value: password }]),
  ]).text;

// A lease's holder: the project, and the session (or the consumer, for a terminal).
export const holderOf = (projectId: number, who: string): string => `project:${projectId}:${who}`;

const HOLDER = /^project:(\d+):(.+)$/;

// Who holds the leases of an instance for one project: session ids, or a consumer's name.
export const holdersFor = (
  holders: ReadonlyArray<string>,
  projectId: number | null,
): Array<string> => [
  ...new Set(
    holders.flatMap((holder) => {
      const match = HOLDER.exec(holder);
      if (match === null) return projectId === null ? [holder] : [];
      if (projectId !== null && Number(match[1]) !== projectId) return [];
      return [match[2] ?? ''];
    }),
  ),
];

const SESSION_HOLDER = /^session:(.+)$/;

// The session a lease holder (as holdersFor gives it) names, or null for a consumer's name.
export const sessionOf = (who: string): string | null => SESSION_HOLDER.exec(who)?.[1] ?? null;

export interface NewAttachment {
  userId: number;
  project: Project;
  instanceId: number;
  definition: ServiceDefinition;
  version: string;
  scope: AttachmentScope;
  user: string;
  databases: ReadonlyArray<string>;
  env: ReadonlyArray<{ carries: EnvValueKind; envName: string }>;
  password: string;
}

/*
 * Writes a new attachment's rows and seals its password, in one transaction, and returns its id.
 * The variable names are checked again under the project's variable lock, so nothing takes one
 * before the commit; the settings are checked again after the insert, which waits for a settings
 * change under way to commit (settings.ts refuseInUse), so a service switched off or a version
 * dropped meanwhile is seen here.
 */
export const writeRows = async (fields: NewAttachment, registry: Registry): Promise<number> =>
  guarded(async () =>
    sequelize.transaction(async (transaction) => {
      const { userId, project, instanceId, definition, version } = fields;
      await lockProjectEnv(transaction, project.id);
      const taken = await takenNames(project.id, null, registry, transaction);
      throwRefusals(
        envRefusals(
          fields.env.map(({ carries, envName }) => ({ path: `env.${carries}`, envName })),
          taken,
          project.name,
        ),
      );
      const [reserved] = await sequelize.query<{ id: number }>(
        `SELECT nextval(pg_get_serial_sequence('"serviceAttachments"', 'id'))::int AS "id"`,
        { type: QueryTypes.SELECT, transaction },
      );
      if (reserved === undefined) throw new Error('The attachments sequence gave no id');
      const { id } = reserved;
      const secret = await insertServiceSecret(transaction, {
        userId,
        projectId: project.id,
        name: `${definition.label} ${version} password (attachment ${id})`,
        value: fields.password,
      });
      await ServiceAttachment.create(
        {
          id,
          userId,
          projectId: project.id,
          instanceId,
          instanceProjectId: definition.isolation === 'shared-instance' ? 0 : project.id,
          service: definition.name,
          version,
          scope: fields.scope,
          dbUser: fields.user,
          secretId: secret.id,
        },
        { transaction },
      );
      const databases = await ServiceDatabase.bulkCreate(
        fields.databases.map((name, position) => ({
          attachmentId: id,
          instanceId,
          name,
          position,
        })),
        { transaction, returning: true },
      );
      const first = databases[0]?.id ?? null;
      await ServiceEnvEntry.bulkCreate(
        fields.env.map(({ carries, envName }) => ({
          attachmentId: id,
          projectId: project.id,
          envName,
          carries,
          databaseId: carries === 'database' || carries === 'url' ? first : null,
          isDefault: true,
          label: null,
        })),
        { transaction },
      );
      await refuseStart(definition, version, transaction);
      return id;
    }),
  );

// Deletes an attachment's rows (its databases and variables by cascade) and its secret.
export const deleteRows = async (
  transaction: Transaction,
  attachment: ServiceAttachment,
): Promise<void> => {
  await ServiceAttachment.destroy({ where: { id: attachment.id }, transaction });
  await deleteServiceSecret(transaction, attachment.userId, attachment.secretId);
};
