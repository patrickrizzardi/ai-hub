import type Project from '../../database/models/Project';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceInstance from '../../database/models/ServiceInstance';
import type {
  AttachInput,
  AttachmentScope,
  EnvValueKind,
} from '../../../shared/validation/ServiceAttachment';
import { envRefusals, takenNames } from './attachmentRows';
import type { FieldRefusal } from './attachmentRows';
import { defaultEntries } from './attachmentViews';
import type { ServiceDefinition } from './definition';
import { databaseRefusal, slugOf, userOf } from './names';
import type { Registry } from './registry';
import { allowedVersionsOf, startRefusal } from './settings';
import type { Refusal } from './settings';

/*
 * What an attach would make, and every name it would refuse, before anything is made: the version
 * (the first allowed when none is asked for), the databases (a slug of the project's name by
 * default) and the variables, each judged against the service's rules and the project's other
 * variables. The attach throws the refusals; the preview shows them. The instance is the project's
 * own, so no other project's names are judged against.
 */

export interface Plan {
  definition: ServiceDefinition;
  version: string;
  scope: AttachmentScope;
  user: string;
  databases: Array<string>;
  env: Array<{ carries: EnvValueKind; envName: string }>;
  // the project's instance of this service and version, when one exists already
  instanceId: number | null;
  // a refusal of the whole attach (service off, version not allowed, already attached)
  whole: Refusal | null;
  refusals: Array<FieldRefusal>;
}

/*
 * Each name's refusal: not a name the service takes, or one that overlaps another of the same
 * attachment (namesCollide: on MySQL `shop` beside `shop_test`, whose scratch grant would reach
 * it), `own` being the names the attachment has already. `path` names where the list sits in the
 * input.
 */
export const databaseRefusals = (
  definition: ServiceDefinition,
  at: { scope: AttachmentScope; path: string },
  names: ReadonlyArray<string>,
  own: ReadonlyArray<string>,
): Array<FieldRefusal> => {
  const seen = [...own];
  return names.flatMap((name, index) => {
    const path = `${at.path}.${index}`;
    const invalid = databaseRefusal(definition, name, at.scope);
    const twice = seen.find((other) => definition.namesCollide(name, other));
    seen.push(name);
    const refusal: Refusal | null =
      invalid ??
      (twice === undefined
        ? null
        : {
            code: 'databaseNamesOverlap',
            message: `"${name}" overlaps "${twice}" in this attachment; pick names that do not extend each other`,
          });
    return refusal === null ? [] : [{ path, refusal }];
  });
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
  const instance = await ServiceInstance.findOne({
    where: { service: definition.name, version, projectId: project.id },
    attributes: ['id'],
  });
  const taken = await takenNames(project.id, null, registry);
  return {
    definition,
    version,
    scope: body.scope,
    user: userOf(project.id),
    databases,
    env,
    instanceId: instance?.id ?? null,
    whole,
    refusals: [
      ...databaseRefusals(definition, { scope: body.scope, path: 'databases' }, databases, []),
      ...envRefusals(
        env.map(({ carries, envName }) => ({ path: `env.${carries}`, envName })),
        taken,
        project.name,
      ),
    ],
  };
};
