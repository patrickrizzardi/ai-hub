import Project from '../../database/models/Project';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceInstance from '../../database/models/ServiceInstance';
import type {
  AttachInput,
  AttachmentScope,
  EnvValueKind,
} from '../../../shared/validation/ServiceAttachment';
import { envRefusals, reservedOwnersOn, takenNames, throwRefusals } from './attachmentRows';
import type { FieldRefusal } from './attachmentRows';
import { defaultEntries } from './attachmentViews';
import type { AdminTarget, ServiceDefinition } from './definition';
import { databaseRefusal, slugOf, userOf } from './names';
import type { Registry } from './registry';
import { allowedVersionsOf, startRefusal } from './settings';
import type { Refusal } from './settings';

// cspell:words shoptest

/*
 * What an attach would make, and every name it would refuse, before anything is made: the version
 * (the first allowed when none is asked for), the databases (a slug of the project's name by
 * default) and the variables, each judged against the service's rules, the other attachments of a
 * shared instance and the project's other variables. The attach throws the refusals; the preview
 * shows them.
 */

export interface Plan {
  definition: ServiceDefinition;
  version: string;
  scope: AttachmentScope;
  user: string;
  databases: Array<string>;
  env: Array<{ carries: EnvValueKind; envName: string }>;
  // the instance it would use, when one exists already
  instanceId: number | null;
  // the caller's other projects on the same shared instance
  sharedWith: Array<string>;
  // a refusal of the whole attach (service off, version not allowed, already attached)
  whole: Refusal | null;
  refusals: Array<FieldRefusal>;
}

const instanceRowFor = async (
  definition: ServiceDefinition,
  version: string,
  projectId: number,
): Promise<ServiceInstance | null> =>
  ServiceInstance.findOne({
    where: {
      service: definition.name,
      version,
      projectId: definition.isolation === 'shared-instance' ? null : projectId,
    },
  });

/*
 * Why two names on one shared server overlap, in plain words, and a name that is safe: one is the
 * other plus `_` and more, which is how a database's test databases are named, so a grant or a drop
 * of the shorter would reach the longer. The example is safe beside `other`: the new name without
 * the `_` after `other` (`shop_test` beside `shop` gives `shoptest`), or the new name plus `2` when
 * it is the shorter (`shop` beside `shop_test` gives `shop2`, which `shop_test` does not extend).
 */
const overlapOf = (name: string, other: string, whose: string): string => {
  const longer = name.startsWith(`${other}_`);
  const [short, long] = longer ? [other, name] : [name, other];
  const joined = `${other}${name.slice(other.length + 1)}`;
  const example = longer && !joined.startsWith(`${other}_`) ? joined : `${short}2`;
  const safe = longer
    ? `a name that does not start with "${other}_", such as "${example}"`
    : `another name, such as "${example}", so that "${other}" is not the new name plus "_" and more`;
  return `"${name}" would share test databases with "${other}", ${whose}: on a shared server a database's test databases are its name plus "_" and more, so "${long}" is one of "${short}"'s, and the grant or the removal of one would reach the other. Pick ${safe}; names that only share their first letters, such as "shop" and "shopping", are safe.`;
};

const collides = (
  definition: ServiceDefinition,
  name: string,
  other: { name: string; project: string },
  version: string,
): Refusal => ({
  code: 'databaseNameCollides',
  message:
    other.name === name
      ? `"${name}" is already ${other.project}'s database on this ${definition.label} ${version} server. Pick another name.`
      : overlapOf(
          name,
          other.name,
          `${other.project}'s database on this ${definition.label} ${version} server`,
        ),
});

/*
 * Each name's refusal on one instance: not a name the service takes, one that overlaps another of
 * the same list (`shop` beside `shop_test`), or one that collides (namesCollide) with another
 * attachment's database there. `path` names where the list sits in the input.
 */
export const databaseRefusals = (
  definition: ServiceDefinition,
  at: { version: string; scope: AttachmentScope; path: string; offset?: number },
  names: ReadonlyArray<string>,
  taken: { own: ReadonlyArray<string>; reserved: ReadonlyArray<{ name: string; project: string }> },
): Array<FieldRefusal> => {
  const seen = [...taken.own];
  return names.flatMap((name, index) => {
    const path = `${at.path}.${index + (at.offset ?? 0)}`;
    const invalid = databaseRefusal(definition, name, at.scope);
    const twice = seen.find((other) => definition.namesCollide(name, other));
    seen.push(name);
    const other = taken.reserved.find((reserved) => definition.namesCollide(name, reserved.name));
    const refusal: Refusal | null =
      invalid ??
      (twice === undefined
        ? null
        : {
            code: 'databaseNamesOverlap',
            message: `"${name}" overlaps "${twice}" in this attachment; pick names that do not extend each other`,
          }) ??
      (other === undefined ? null : collides(definition, name, other, at.version));
    return refusal === null ? [] : [{ path, refusal }];
  });
};

/*
 * Databases on the shared server that no attachment owns, which a new name must not reach: equal
 * to one, or extending or extended by one with `_` (namesCollide), since its scratch grant or its
 * drop would then cover that data (a deleted project's leftover would be handed to this one). Those
 * in `adoptable` are the project's own (adoptableOf) and are taken back.
 */
export const leftoverRefusals = (
  definition: ServiceDefinition,
  { names, path }: { names: ReadonlyArray<string>; path: string },
  {
    onServer,
    owned,
    adoptable = new Set<string>(),
  }: {
    onServer: ReadonlyArray<string>;
    owned: ReadonlyArray<string>;
    adoptable?: ReadonlySet<string>;
  },
): Array<FieldRefusal> => {
  const unowned = onServer.filter(
    (name) =>
      !adoptable.has(name) && !owned.some((mine) => name === mine || name.startsWith(`${mine}_`)),
  );
  return names.flatMap((name, index) => {
    const left = unowned.find((other) => definition.namesCollide(name, other));
    if (left === undefined) return [];
    return [
      {
        path: `${path}.${index}`,
        refusal: {
          code: 'databaseNameLeftover' as const,
          message: `${
            left === name
              ? `The ${definition.label} server already holds a database named "${name}" that no project attaches (a deleted project's, most likely), and its data would go to this one. Pick another name.`
              : overlapOf(
                  name,
                  left,
                  `a database the ${definition.label} server holds that no project attaches (a deleted project's, most likely)`,
                )
          } "${left}" stays on the server: only Wipe data on this shared ${definition.label} instance clears it, which removes every project's databases on it and is refused while another account's project attaches it.`,
        },
      },
    ];
  });
};

/*
 * Of the databases on a shared server that no attachment owns, those the new attachment will own
 * (one of its names, or a scratch database of one) whose only grantees are `user`, the project's own,
 * or the project's per-database users (`<user>_d<n>`):
 * what a crash between an attach's provision and its rows left behind (with any scratch database
 * the project's agents made). Its own data, so the project's next attach takes them back instead of
 * being refused for good. Anything else stays a leftover: a database with no grantee or any other,
 * and one of the project's own that the new names only reach (an orphan `shop` beside a new
 * `shop_test`), which the new attachment would not own, so it would stay on the server unowned.
 */
export const adoptableOf = async (
  definition: ServiceDefinition,
  admin: AdminTarget,
  {
    user,
    names,
    onServer,
    owned,
  }: {
    user: string;
    names: ReadonlyArray<string>;
    onServer: ReadonlyArray<string>;
    owned: ReadonlyArray<string>;
  },
): Promise<Set<string>> => {
  const candidates = onServer.filter(
    (name) =>
      !owned.some((mine) => name === mine || name.startsWith(`${mine}_`)) &&
      names.some((wanted) => name === wanted || name.startsWith(`${wanted}_`)),
  );
  if (definition.granteesOf === undefined || candidates.length === 0) return new Set();
  const ownDatabaseUser = new RegExp(`^${user}_d\\d+$`);
  const grantees = await definition.granteesOf(admin, candidates);
  return new Set(
    candidates.filter((name) => {
      const who = grantees.get(name) ?? [];
      // the attachment's own user, or one of its databases' (names.ts databaseUserOf)
      return who.length > 0 && who.every((one) => one === user || ownDatabaseUser.test(one));
    }),
  );
};

// On a running shared server: throws for a name it holds that no attachment owns (and that is not
// the project's own orphan, adoptableOf), or for one that collides with another attachment's
// (asked again here, under the instance's lock).
export const refuseOnServer = async (
  definition: ServiceDefinition,
  admin: AdminTarget,
  instanceId: number,
  names: {
    list: ReadonlyArray<string>;
    path: string;
    except: number | null;
    user: string;
    // the account asking, whose own projects a refusal names
    viewer: number;
  },
): Promise<void> => {
  if (definition.isolation !== 'shared-instance') return;
  const reserved = await reservedOwnersOn(instanceId, names.except, names.viewer);
  throwRefusals(
    databaseRefusals(
      definition,
      { version: admin.version, scope: 'project', path: names.path },
      names.list,
      { own: [], reserved },
    ).filter(({ refusal }) => refusal.code === 'databaseNameCollides'),
  );
  const owned = reserved.map(({ name }) => name);
  const onServer = await definition.listDatabases(admin);
  const adoptable = await adoptableOf(definition, admin, {
    user: names.user,
    names: names.list,
    onServer,
    owned,
  });
  throwRefusals(
    leftoverRefusals(
      definition,
      { names: names.list, path: names.path },
      { onServer, owned, adoptable },
    ),
  );
};

const sharedWithOf = async (project: Project, instanceId: number): Promise<Array<string>> => {
  const on = await ServiceAttachment.findAll({ where: { instanceId }, attributes: ['projectId'] });
  const rows = await Project.findAll({
    where: { userId: project.userId, id: on.map(({ projectId }) => projectId) },
    attributes: ['name'],
    order: [['name', 'ASC']],
  });
  return rows.map(({ name }) => name);
};

export const planAttach = async (
  registry: Registry,
  project: Project,
  body: AttachInput,
): Promise<Plan> => {
  const definition = registry.get(body.service);
  const allowed = await allowedVersionsOf(definition);
  const version = body.version ?? allowed[0] ?? definition.defaultVersions[0] ?? '';
  const databases = definition.hasDatabases ? (body.databases ?? [slugOf(project.name)]) : [];
  const env = defaultEntries(definition, body.env);
  let whole = await startRefusal(definition, version);
  const existing = await ServiceAttachment.count({
    where: { projectId: project.id, service: definition.name, version },
  });
  if (whole === null && existing > 0) {
    whole = {
      code: 'alreadyAttached',
      message: `${project.name} already attaches ${definition.label} ${version}`,
    };
  }
  const instance = await instanceRowFor(definition, version, project.id);
  const reserved =
    instance === null ? [] : await reservedOwnersOn(instance.id, null, project.userId);
  const taken = await takenNames(project.id, null, registry);
  return {
    definition,
    version,
    scope: body.scope,
    user: userOf(project.id),
    databases,
    env,
    instanceId: instance?.id ?? null,
    sharedWith:
      instance === null || definition.isolation !== 'shared-instance'
        ? []
        : await sharedWithOf(project, instance.id),
    whole,
    refusals: [
      ...databaseRefusals(
        definition,
        { version, scope: body.scope, path: 'databases' },
        databases,
        {
          own: [],
          reserved,
        },
      ),
      ...envRefusals(
        env.map(({ carries, envName }) => ({ path: `env.${carries}`, envName })),
        taken,
        project.name,
      ),
    ],
  };
};
