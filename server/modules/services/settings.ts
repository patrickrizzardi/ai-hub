import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import ServiceSetting from '../../database/models/ServiceSetting';
import ServicesSettings from '../../database/models/ServicesSettings';
import {
  idleMinutesSpec,
  isAllowedIdleMinutes,
  ServiceSettingsPatchSchema,
  ServicesPatchSchema,
  VersionCheckInputSchema,
} from '../../../shared/validation/Services';
import type {
  ServiceSettingsUpdate,
  ServiceSettingsView,
  ServicesView,
  VersionCheck,
} from '../../../shared/validation/Services';
import type { ServicesErrorCode } from '../../../shared/validation/ServiceAttachment';
import { publishHubRowUpdated } from '../library/rowUpdated';
import type { ServiceDefinition } from './definition';
import { namesOf, removalEffect, ServicesError } from './errors';
import { tagChecker } from './imageTags';
import type { TagChecker } from './imageTags';
import { IMAGE_TAG, registry as catalog } from './registry';
import type { Registry } from './registry';

/*
 * The owner's service settings (migration 75), read the way the hub's own settings are
 * (modules/settings/hubSettings.ts): a stored value wins, a stored null or a missing row falls
 * through to the default, and the idle timeout has the environment between the two. Everything
 * that needs one asks here on each use; the rows are small and read rarely (a start, a page load),
 * so nothing is cached and a second hub process would see a change at once.
 *
 * A write returns the full view, which the client swaps in, and the same view goes to every
 * signed-in client as a rowUpdated message (serviceSettings for one service, services for the
 * idle timeout): the settings are the hub's, not one user's.
 */

const warned = new Set<string>();

const warnOnce = (key: string, message: string): void => {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
};

const settingView = (
  definition: ServiceDefinition,
  row: ServiceSetting | null,
): ServiceSettingsView => {
  const enabled = row?.enabled ?? null;
  const versions = row?.allowedVersions ?? null;
  const fallbackVersions = [...definition.defaultVersions];
  return {
    service: definition.name,
    label: definition.label,
    repository: definition.repository,
    enabled: {
      value: enabled ?? false,
      source: enabled === null ? 'default' : 'stored',
      stored: enabled,
      fallback: false,
    },
    allowedVersions: {
      value: versions ?? fallbackVersions,
      source: versions === null ? 'default' : 'stored',
      stored: versions,
      fallback: fallbackVersions,
    },
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
};

const idleFromEnvironment = (): number | null => {
  const raw = Bun.env[idleMinutesSpec.env]?.trim() ?? '';
  if (raw === '') return null;
  const value = Number(raw);
  if (isAllowedIdleMinutes(value)) return value;
  warnOnce(`env:${raw}`, `${idleMinutesSpec.env}=${raw} is out of bounds; ignored`);
  return null;
};

const hubRow = async (): Promise<ServicesSettings> => {
  const row = await ServicesSettings.findByPk(1);
  if (row === null) {
    // migration 75 inserts it, and an applied migration never runs again, so the row is put back by
    // hand
    throw new Error(
      'The servicesSettings row is missing; restore it with INSERT INTO "servicesSettings" (id) VALUES (1)',
    );
  }
  return row;
};

const idleView = (row: ServicesSettings): ServicesView['idleMinutes'] => {
  const env = idleFromEnvironment();
  const fallback = env ?? idleMinutesSpec.fallback;
  let stored = row.idleMinutes;
  if (stored !== null && !isAllowedIdleMinutes(stored)) {
    warnOnce(
      `row:${stored}`,
      `The stored service idleMinutes (${stored}) is out of bounds; ignored`,
    );
    stored = null;
  }
  if (stored !== null) return { value: stored, source: 'stored', stored, fallback };
  return {
    value: fallback,
    source: env === null ? 'default' : 'environment',
    stored: null,
    fallback,
  };
};

// One service's settings; an unknown service throws ServicesError notFound.
export const findServiceSettings = async (
  name: string,
  registry: Registry = catalog,
): Promise<ServiceSettingsView> => {
  const definition = registry.get(name);
  return settingView(definition, await ServiceSetting.findByPk(definition.name));
};

export const findServicesView = async (registry: Registry = catalog): Promise<ServicesView> => {
  const [row, settings] = await Promise.all([hubRow(), ServiceSetting.findAll()]);
  const byName = new Map(settings.map((setting) => [setting.service, setting]));
  return {
    idleMinutes: idleView(row),
    services: registry
      .list()
      .map((definition) => settingView(definition, byName.get(definition.name) ?? null)),
    updatedAt: row.updatedAt.toISOString(),
  };
};

// The idle timeout in force, in minutes; 0 means an idle instance is never stopped for that.
export const idleMinutes = async (): Promise<number> => idleView(await hubRow()).value;

/*
 * The settings guards (docs/services.md, "The catalog and the settings"): a service stays on while
 * any project attaches it, and a version stays allowed while an attachment uses it, judged on the
 * values the change would leave in force (a null falls back to the defaults). Refused with the
 * caller's own projects named and every other account's only counted, since a project's name is
 * its owner's to show. Under a share lock on serviceAttachments, held by the caller's transaction
 * until the change commits, so an attach that commits first is seen here, and one that comes after
 * reads the changed settings when it checks them again before its own commit (attachmentRows.ts
 * writeRows, which calls refuseStart).
 */
interface AttachmentUse {
  version: string;
  projectId: string;
  project: string;
  projectOwnerId: string;
}

const holdersOf = (
  uses: ReadonlyArray<AttachmentUse>,
  callerId: number,
): { subject: string; plural: boolean; othersHold: boolean } => {
  const own = new Map<string, string>();
  const others = new Set<string>();
  for (const use of uses) {
    if (Number(use.projectOwnerId) === callerId) own.set(use.projectId, use.project);
    else others.add(use.projectId);
  }
  const names = [...own.values()].sort((left, right) => left.localeCompare(right));
  const otherCount =
    others.size === 0
      ? []
      : [
          `${others.size === 1 ? '1 project' : `${others.size} projects`} of ${others.size === 1 ? 'another account' : 'other accounts'}`,
        ];
  return {
    subject: namesOf([...names, ...otherCount]),
    plural: names.length + otherCount.length > 1 || others.size > 1,
    othersHold: others.size > 0,
  };
};

const removeFirst = (definition: ServiceDefinition, othersHold: boolean): string =>
  `Remove those attachments first${othersHold ? ' (you can remove only your own; the other accounts hold theirs)' : ''}; ${removalEffect(definition)}.`;

const refuseInUse = async (
  definition: ServiceDefinition,
  next: { enabled: boolean; allowedVersions: ReadonlyArray<string> },
  callerId: number,
  transaction: Transaction,
): Promise<void> => {
  await sequelize.query('LOCK TABLE "serviceAttachments" IN SHARE MODE', { transaction });
  const uses = await sequelize.query<AttachmentUse>(
    `SELECT a."version", p."id" AS "projectId", p."name" AS "project", p."userId" AS "projectOwnerId"
       FROM "serviceAttachments" a JOIN "projects" p ON p."id" = a."projectId"
      WHERE a."service" = :service ORDER BY p."name", a."version"`,
    { type: QueryTypes.SELECT, replacements: { service: definition.name }, transaction },
  );
  if (!next.enabled && uses.length > 0) {
    const holders = holdersOf(uses, callerId);
    throw new ServicesError(
      `${definition.label} cannot be switched off while ${holders.subject} ${holders.plural ? 'attach' : 'attaches'} it. ${removeFirst(definition, holders.othersHold)}`,
      'conflict',
      'serviceInUse',
    );
  }
  const dropped = uses.filter(({ version }) => !next.allowedVersions.includes(version));
  if (dropped.length > 0) {
    const versions = [...new Set(dropped.map(({ version }) => version))];
    const holders = holdersOf(dropped, callerId);
    throw new ServicesError(
      `${definition.label} ${namesOf(versions)} cannot leave the allowed versions while ${holders.subject} ${holders.plural ? 'use' : 'uses'} ${versions.length === 1 ? 'it' : 'them'}. ${removeFirst(definition, holders.othersHold)}`,
      'conflict',
      'versionInUse',
    );
  }
};

type Looked = ServiceSettingsUpdate['checked'];

/*
 * Each of `versions` (ones a patch adds to the versions in force) looked up on the image's registry
 * (imageTags.ts), all at once: one the registry says does not exist is refused (versionNotFound, at
 * its place in the patch's list `list`), and the rest answer whether the registry confirmed them.
 */
const lookUp = async (
  definition: ServiceDefinition,
  { versions, list }: { versions: ReadonlyArray<string>; list: ReadonlyArray<string> },
  tags: TagChecker,
): Promise<Looked> => {
  const looked = await Promise.all(
    versions.map(async (version) => {
      const tag = definition.tagOf(version);
      if (!IMAGE_TAG.test(tag)) {
        throw new ServicesError(
          `${definition.label} ${version} does not map to an image tag`,
          'invalid',
        );
      }
      return { version, tag, state: await tags.check(definition.imageRegistry, tag) };
    }),
  );
  const missing = looked.filter(({ state }) => state === 'notFound');
  const where = definition.imageRegistry.label;
  const sayMissing = ({ version, tag }: { version: string; tag: string }): string =>
    `${definition.label} ${version} isn't on ${where}: ${where} has no ${definition.repository} image tagged "${tag}". Check the version for a typo; nothing was saved.`;
  const [first] = missing;
  if (first !== undefined) {
    throw new ServicesError(sayMissing(first), 'invalid', 'versionNotFound', {
      issues: missing.map((one) => ({
        path: `allowedVersions.${list.indexOf(one.version)}`,
        message: sayMissing(one),
      })),
    });
  }
  return looked.map(({ version, state }) => ({
    version,
    verified: state === 'exists',
    registry: where,
  }));
};

// The versions of `list` that `inForce` does not hold: what a patch adds.
const addedTo = (list: ReadonlyArray<string>, inForce: ReadonlyArray<string>): Array<string> =>
  list.filter((version) => !inForce.includes(version));

/*
 * Whether one version is a tag on the service's image registry, looked up as an update adding it
 * would be (the same tag mapping, cache and deadline), with nothing written. Invalid input throws
 * ValiError (400); a version that maps to no image tag, a ServicesError invalid.
 */
export const checkVersion = async (
  name: string,
  input: unknown,
  registry: Registry = catalog,
  tags: TagChecker = tagChecker(),
): Promise<VersionCheck> => {
  const definition = registry.get(name);
  const { version } = v.parse(VersionCheckInputSchema, input);
  const tag = definition.tagOf(version);
  if (!IMAGE_TAG.test(tag)) {
    throw new ServicesError(
      `${definition.label} ${version} does not map to an image tag`,
      'invalid',
    );
  }
  const state = await tags.check(definition.imageRegistry, tag);
  return {
    status: state === 'notFound' ? 'missing' : state,
    registry: definition.imageRegistry.label,
  };
};

/*
 * Stores the fields the input names for one service (null clears one) and returns its settings,
 * with each version it added looked up on the image's registry (lookUp). Invalid input throws
 * ValiError (400) and writes nothing; an empty input writes nothing. A version the registry says
 * does not exist is refused with a ServicesError invalid (versionNotFound), and a change that would
 * switch off a service a project attaches, or drop a version one uses, with a ServicesError conflict
 * (serviceInUse, versionInUse; the message names only `callerId`'s own projects); each writes nothing.
 */
export const updateServiceSettings = async (
  name: string,
  input: unknown,
  {
    callerId,
    registry = catalog,
    tags = tagChecker(),
  }: { callerId: number; registry?: Registry; tags?: TagChecker },
): Promise<ServiceSettingsUpdate> => {
  const definition = registry.get(name);
  const patch = v.parse(ServiceSettingsPatchSchema, input);
  const changes = {
    ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
    ...(patch.allowedVersions === undefined ? {} : { allowedVersions: patch.allowedVersions }),
  };
  if (Object.keys(changes).length === 0) {
    return { ...(await findServiceSettings(name, registry)), checked: [] };
  }
  const list = patch.allowedVersions ?? [];
  // looked up before the transaction, since a registry may take seconds to answer
  const early = await lookUp(
    definition,
    {
      versions: addedTo(list, (await findServiceSettings(name, registry)).allowedVersions.value),
      list,
    },
    tags,
  );
  let checked: Looked = [];
  const row = await sequelize.transaction(async (transaction) => {
    // one settings write of a service at a time, so the versions in force are read here and stay
    // what this write replaces: a version another write took off the list meanwhile is added by
    // this one, and looked up like any other, never saved unchecked
    await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
      replacements: { key: `serviceSettings:${definition.name}` },
      transaction,
    });
    const current = await ServiceSetting.findByPk(definition.name, { transaction });
    const added = addedTo(list, settingView(definition, current).allowedVersions.value);
    const late = added.filter((version) => !early.some((one) => one.version === version));
    checked = [
      ...early.filter(({ version }) => added.includes(version)),
      ...(await lookUp(definition, { versions: late, list }, tags)),
    ];
    const enabled = changes.enabled === undefined ? (current?.enabled ?? null) : changes.enabled;
    const versions =
      changes.allowedVersions === undefined
        ? (current?.allowedVersions ?? null)
        : changes.allowedVersions;
    const next = {
      enabled: enabled ?? false,
      allowedVersions: versions ?? [...definition.defaultVersions],
    };
    await refuseInUse(definition, next, callerId, transaction);
    const [stored] = await ServiceSetting.upsert(
      { service: definition.name, ...changes, updatedAt: new Date() },
      { returning: true, transaction },
    );
    return stored;
  });
  const view = settingView(definition, row);
  publishHubRowUpdated({ type: 'rowUpdated', kind: 'serviceSettings', row: view });
  return { ...view, checked };
};

// Stores the hub-wide service settings the input names (null clears one) and returns them all.
export const updateServicesSettings = async (
  input: unknown,
  registry: Registry = catalog,
): Promise<ServicesView> => {
  const patch = v.parse(ServicesPatchSchema, input);
  if (patch.idleMinutes === undefined) return findServicesView(registry);
  await ServicesSettings.update(
    { idleMinutes: patch.idleMinutes, updatedAt: new Date() },
    { where: { id: 1 } },
  );
  const view = await findServicesView(registry);
  publishHubRowUpdated({ type: 'rowUpdated', kind: 'services', row: view });
  return view;
};

export interface Refusal {
  code: ServicesErrorCode;
  message: string;
}

// Whether the service may start this version now, with the reason when not.
export const startRefusal = async (
  definition: ServiceDefinition,
  version: string,
  transaction?: Transaction,
): Promise<Refusal | null> => {
  const view = settingView(
    definition,
    await ServiceSetting.findByPk(
      definition.name,
      transaction === undefined ? {} : { transaction },
    ),
  );
  if (!view.enabled.value) {
    return {
      code: 'serviceDisabled',
      message: `${definition.label} is switched off in Settings › Services`,
    };
  }
  if (!view.allowedVersions.value.includes(version)) {
    return {
      code: 'versionNotAllowed',
      message: `${definition.label} ${version} is not an allowed version; allow it in Settings › Services`,
    };
  }
  return null;
};

// startRefusal, thrown as the ServicesError conflict a route answers 409 with.
export const refuseStart = async (
  definition: ServiceDefinition,
  version: string,
  transaction?: Transaction,
): Promise<void> => {
  const refusal = await startRefusal(definition, version, transaction);
  if (refusal !== null) throw new ServicesError(refusal.message, 'conflict', refusal.code);
};

// The versions allowed now.
export const allowedVersionsOf = async (definition: ServiceDefinition): Promise<Array<string>> =>
  settingView(definition, await ServiceSetting.findByPk(definition.name)).allowedVersions.value;
