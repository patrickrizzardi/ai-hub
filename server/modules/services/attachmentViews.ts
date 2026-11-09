import Project from '../../database/models/Project';
import Session from '../../database/models/Session';
import type {
  AttachInput,
  AttachmentScope,
  AttachmentView,
  EnvEntryView,
  EnvValueKind,
  ServiceVariableView,
} from '../../../shared/validation/ServiceAttachment';
import type { ServiceInstanceView } from '../../../shared/validation/Services';
import { publishRowUpdated } from '../library/rowUpdated';
import { holdersFor, sessionOf } from './attachmentRows';
import type { AttachmentCtx, Loaded } from './attachmentRows';
import type { ServiceDefinition } from './definition';
import { viewFor } from './instanceAccess';
import type { Instances } from './instances';
import type { Registry } from './registry';

/*
 * What the attachments look like to a client (shared/validation/ServiceAttachment.ts): an
 * attachment with its instance, databases, variables and the sessions holding it; a variable's
 * preview, which is what it reads in a session's sandbox with the service's usual port and no
 * password; and the variables the Secrets page lists beside typed secrets.
 */

const SECRET_MASK = '••••';

const SESSION_MASK = '_s…';

const SANDBOX_HOST = '127.0.0.1';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const previewOf = (
  definition: ServiceDefinition,
  at: { version: string; user: string; scope: AttachmentScope },
  carries: EnvValueKind,
  database: string | null,
): string | null => {
  if (carries === 'password') return null;
  const shown = database === null ? '' : `${database}${at.scope === 'session' ? SESSION_MASK : ''}`;
  const values = definition.exposedValues(
    { host: SANDBOX_HOST, port: definition.containerPort, version: at.version },
    { user: at.user, password: SECRET_MASK, database: shown },
  );
  return String(values[carries]);
};

// The default variables a new attachment gets, renamed as the input asks.
export const defaultEntries = (
  definition: ServiceDefinition,
  env: AttachInput['env'],
): Array<{ carries: EnvValueKind; envName: string }> =>
  definition.defaultEnv
    .filter(({ carries }) => definition.hasDatabases || carries !== 'database')
    .map(({ carries, envName }) => ({ carries, envName: env[carries] ?? envName }));

// The session ids among an instance's lease holders for one project.
export const sessionIdsHolding = (
  instances: Instances,
  instanceId: number,
  projectId: number,
): Array<string> =>
  holdersFor(instances.leaseHolders(instanceId), projectId).flatMap((who) => {
    const session = sessionOf(who);
    return session === null ? [] : [session];
  });

const sessionTitles = async (ids: ReadonlyArray<string>): Promise<Map<string, string>> => {
  // a session's id is a UUID; a holder that names anything else has no title to read
  const uuids = ids.filter((id) => UUID.test(id));
  if (uuids.length === 0) return new Map();
  const rows = await Session.findAll({ where: { id: uuids }, attributes: ['id', 'title'] });
  return new Map(rows.map(({ id, title }) => [id, title ?? 'An untitled session']));
};

const entryViews = (definition: ServiceDefinition, loaded: Loaded): Array<EnvEntryView> => {
  const { attachment, databases, entries } = loaded;
  return entries.map((entry) => {
    const row = databases.find((found) => found.id === entry.databaseId);
    const database = row?.name ?? null;
    // a variable naming a database carries that database's own user
    const at = {
      version: attachment.version,
      user: row?.dbUser ?? attachment.dbUser,
      scope: attachment.scope,
    };
    return {
      id: entry.id,
      envName: entry.envName,
      carries: entry.carries,
      database,
      isDefault: entry.isDefault,
      label: entry.label,
      preview: previewOf(definition, at, entry.carries, database),
    };
  });
};

export const viewsOf = async (
  { instances, registry }: Pick<AttachmentCtx, 'instances' | 'registry'>,
  rows: ReadonlyArray<Loaded>,
): Promise<Array<AttachmentView>> => {
  if (rows.length === 0) return [];
  const instanceIds = [...new Set(rows.map(({ attachment }) => attachment.instanceId))];
  const views = new Map<number, ServiceInstanceView>(
    await Promise.all(
      instanceIds.map(async (id): Promise<[number, ServiceInstanceView]> => [
        id,
        await instances.find(id),
      ]),
    ),
  );
  const projects = await Project.findAll({
    where: { id: [...new Set(rows.map(({ attachment }) => attachment.projectId))] },
    attributes: ['id', 'name'],
  });
  const holding = new Map(
    rows.map(({ attachment }) => [
      attachment.id,
      sessionIdsHolding(instances, attachment.instanceId, attachment.projectId),
    ]),
  );
  const titles = await sessionTitles([...new Set([...holding.values()].flat())]);
  // each instance as the attachment's owner may see it (another account's names scrubbed)
  const seen = await Promise.all(
    rows.map(async ({ attachment }) => {
      const found = views.get(attachment.instanceId);
      return found === undefined ? undefined : viewFor(attachment.userId, found);
    }),
  );
  return rows.map((loaded, index) => {
    const { attachment, databases } = loaded;
    const definition = registry.get(attachment.service);
    const instance = seen[index];
    if (instance === undefined) throw new Error(`Attachment ${attachment.id} has no instance`);
    return {
      id: attachment.id,
      projectId: attachment.projectId,
      projectName: projects.find(({ id }) => id === attachment.projectId)?.name ?? '',
      service: attachment.service,
      label: definition.label,
      version: attachment.version,
      isolation: definition.isolation,
      scope: attachment.scope,
      user: attachment.dbUser,
      databases: databases.map(({ name }) => name),
      env: entryViews(definition, loaded),
      notes: definition.notes(attachment.version),
      instance,
      sessionsUsing: (holding.get(attachment.id) ?? []).map((id) => ({
        id,
        name: titles.get(id) ?? 'A session',
      })),
      failure: attachment.failure,
      failureKind: attachment.failureKind,
      lastUsedAt: attachment.lastUsedAt?.toISOString() ?? null,
      createdAt: attachment.createdAt.toISOString(),
      updatedAt: attachment.updatedAt.toISOString(),
    };
  });
};

// Pushes each attachment's fresh view to its owner's clients; never throws (a push follows a write).
export const publishViews = async (
  ctx: Pick<AttachmentCtx, 'instances' | 'registry'>,
  rows: ReadonlyArray<Loaded>,
): Promise<void> => {
  try {
    for (const view of await viewsOf(ctx, rows)) {
      const owner = rows.find(({ attachment }) => attachment.id === view.id)?.attachment.userId;
      if (owner !== undefined) {
        publishRowUpdated(owner, { type: 'rowUpdated', kind: 'serviceAttachment', row: view });
      }
    }
  } catch (error) {
    console.error('Pushing service attachments failed', error);
  }
};

export const variableViews = (
  registry: Registry,
  rows: ReadonlyArray<Loaded>,
): Array<ServiceVariableView> =>
  rows.flatMap((loaded) => {
    const { attachment } = loaded;
    const definition = registry.get(attachment.service);
    return entryViews(definition, loaded).map((entry, index) => ({
      source: 'service' as const,
      id: entry.id,
      projectId: attachment.projectId,
      envName: entry.envName,
      label: entry.label,
      carries: entry.carries,
      database: entry.database,
      isDefault: entry.isDefault,
      preview: entry.preview,
      attachment: {
        id: attachment.id,
        service: attachment.service,
        label: definition.label,
        version: attachment.version,
        scope: attachment.scope,
      },
      lastUsedAt: attachment.lastUsedAt?.toISOString() ?? null,
      createdAt:
        loaded.entries[index]?.createdAt.toISOString() ?? attachment.createdAt.toISOString(),
      updatedAt:
        loaded.entries[index]?.updatedAt.toISOString() ?? attachment.updatedAt.toISOString(),
    }));
  });
