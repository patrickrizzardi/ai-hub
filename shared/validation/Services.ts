import * as v from 'valibot';

/*
 * Services: the databases and caches the hub runs for its agents' projects (docs/services.md,
 * server/modules/services/). The catalog is code, a registry of service definitions; what the owner
 * sets is per service (serviceSettings, migration 75) plus the idle timeout, stored in the one-row
 * servicesSettings table (migration 75) and changed with PATCH /api/v1/services.
 *
 * A service's settings, like the hub's: a stored value wins, and a stored null (or no row at all)
 * means the default applies; `source` says which.
 *   enabled          whether the service may start at all; off by default
 *   allowedVersions  the versions the owner allows, each a tag of the service's official image
 *                    repository (or, for Dragonfly, its release number); the default is the newest
 *                    major version the definition names
 *
 * An instance is one container (serviceInstances, migration 75). Its state:
 *   starting  the hub is starting it and waits for its health check; past the normal window (60 s)
 *             for a container whose check is still starting, it keeps waiting while its log moves (up to 1 hour) and
 *             the instance carries a `recovery` (see ServiceRecoverySchema); a stop then ends the
 *             wait at once and stops the container, where any other action waits for the start
 *   running   healthy
 *   stopping  the hub is stopping it (up to 60 s, so a database is not killed mid-write)
 *   failed    the last start failed; `failure` holds the container's last log lines
 *
 * GET   /api/v1/services                 ServicesView: the idle timeout and every catalog service
 * PATCH /api/v1/services                 ServicesPatch (the idle timeout); answers the ServicesView
 * GET   /api/v1/services/:service        ServiceSettingsView; an unknown service answers 404
 * PATCH /api/v1/services/:service        ServiceSettingsPatch; answers the ServiceSettingsUpdate
 *                                        (a version it adds is looked up on its registry first)
 * POST  /api/v1/services/:service/check-version  VersionCheckInput; answers the VersionCheck, and
 *                                        changes nothing (the Add version dialog asks as the owner
 *                                        types)
 * Every instance is one project's (projectId): one container per project, service and version.
 * An account sees and acts on an instance only when it owns that project. An instance it may not
 * see answers exactly as one that does not exist (404), and its pushes never reach that account's
 * clients.
 *
 * GET   /api/v1/service-instances        ServiceInstanceView[], the instances the caller sees,
 *                                        oldest first
 * POST  /api/v1/service-instances/:id/start|stop|wipe
 *   answers the instance as it is once the action has begun (start: starting, or running when it
 *   already was; stop and wipe: stopping, stopped when it already was, or failed for a failed
 *   instance, which keeps its failure until it has stopped), and the end (running, failed, stopped)
 *   arrives as a rowUpdated message of kind serviceInstance. Each is safe to send twice. A start of
 *   a disabled service or of a version no longer allowed answers 409; a wipe while a session holds
 *   a lease on the instance answers 409; the daemon not answering, or not in time, answers 409; an
 *   unknown instance, or one the caller may not see, answers 404.
 * A settings change reaches every client as a rowUpdated of kind serviceSettings (one service) or
 * services (the idle timeout): the settings are the hub's, not a user's. An instance change reaches
 * the clients of the account that owns its project as one of kind serviceInstance.
 */

export const serviceStates = ['stopped', 'starting', 'running', 'stopping', 'failed'] as const;

export type ServiceState = (typeof serviceStates)[number];

// A service's catalog key (a definition's name).
export const SERVICE_NAME = /^[a-z][a-z0-9-]{0,31}$/;

// A version as the owner writes it: the characters of an image tag, and nothing that could name
// another repository or a digest (no `/`, `:` or `@`).
export const SERVICE_VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const MAX_ALLOWED_VERSIONS = 20;

export const ServiceVersionSchema = v.pipe(
  v.string(),
  v.regex(SERVICE_VERSION, 'A version is a tag: letters, digits, ".", "_" and "-", at most 64'),
);

// PATCH /api/v1/services/:service: either field, null clears the stored value so the default
// applies; an unknown field is refused. A list replaces the whole list, and holds 1 to 20 versions
// with no repeats (to allow none, switch the service off).
export const ServiceSettingsPatchSchema = v.strictObject({
  enabled: v.optional(v.nullable(v.boolean())),
  allowedVersions: v.optional(
    v.nullable(
      v.pipe(
        v.array(ServiceVersionSchema),
        v.minLength(1, 'Allow at least one version, or switch the service off'),
        v.maxLength(MAX_ALLOWED_VERSIONS, `At most ${MAX_ALLOWED_VERSIONS} versions`),
        v.check((list) => new Set(list).size === list.length, 'A version is listed twice'),
      ),
    ),
  ),
});

export type ServiceSettingsPatch = v.InferOutput<typeof ServiceSettingsPatchSchema>;

const source = v.picklist(['stored', 'default']);

export const ServiceSettingsViewSchema = v.object({
  service: v.string(),
  label: v.string(),
  // the official image repository every version is pulled from
  repository: v.string(),
  enabled: v.object({
    value: v.boolean(),
    source,
    stored: v.nullable(v.boolean()),
    fallback: v.boolean(),
  }),
  allowedVersions: v.object({
    value: v.array(v.string()),
    source,
    stored: v.nullable(v.array(v.string())),
    fallback: v.array(v.string()),
  }),
  // when the owner last changed this service's settings, null when never
  updatedAt: v.nullable(v.string()),
});

export type ServiceSettingsView = v.InferOutput<typeof ServiceSettingsViewSchema>;

/*
 * The answer to PATCH /api/v1/services/:service: the settings as they now stand, and each version
 * the update added to the allowed list, looked up on the image's registry (`verified` false when
 * the registry could not be asked just now: the version is saved, and pulled at its first use, whose
 * start fails then if the tag does not exist); empty when it added none. A version the registry
 * says does not exist is refused with versionNotFound instead, and nothing is saved. The push and
 * the GET carry the settings alone.
 */
export const ServiceSettingsUpdateSchema = v.object({
  ...ServiceSettingsViewSchema.entries,
  // registry: where it was looked up, as the owner reads it ("Docker Hub")
  checked: v.array(v.object({ version: v.string(), verified: v.boolean(), registry: v.string() })),
});

export type ServiceSettingsUpdate = v.InferOutput<typeof ServiceSettingsUpdateSchema>;

// POST /api/v1/services/:service/check-version: one version, as the owner writes it.
export const VersionCheckInputSchema = v.strictObject({ version: ServiceVersionSchema });

export type VersionCheckInput = v.InferOutput<typeof VersionCheckInputSchema>;

/*
 * Whether a version is a tag on the service's image registry, looked up the way an update that adds
 * it is: `exists`, `missing` (the registry has no such tag; an update adding it is refused with
 * versionNotFound), or `unverified` (the registry could not be asked just now; an update adding it
 * is saved unconfirmed). `registry` is where it was looked up, as the owner reads it ("Docker Hub").
 */
export const VersionCheckSchema = v.object({
  status: v.picklist(['exists', 'missing', 'unverified']),
  registry: v.string(),
});

export type VersionCheck = v.InferOutput<typeof VersionCheckSchema>;

/*
 * The idle timeout: how many minutes an instance no lease holds keeps running before the hub stops
 * it; 0 never stops one for that. Read like a hub setting: stored, else HUB_SERVICE_IDLE_MINUTES,
 * else 30; a value out of bounds falls through with a warning.
 */
export const idleMinutesSpec = {
  env: 'HUB_SERVICE_IDLE_MINUTES',
  fallback: 30,
  min: 1,
  max: 1440,
} as const;

export const isAllowedIdleMinutes = (value: number): boolean =>
  Number.isSafeInteger(value) &&
  (value === 0 || (value >= idleMinutesSpec.min && value <= idleMinutesSpec.max));

// PATCH /api/v1/services: the hub-wide service settings; null clears the stored value.
export const ServicesPatchSchema = v.strictObject({
  idleMinutes: v.optional(
    v.nullable(
      v.pipe(
        v.number(),
        v.check(
          isAllowedIdleMinutes,
          `Must be a whole number from ${idleMinutesSpec.min} to ${idleMinutesSpec.max}, or 0`,
        ),
      ),
    ),
  ),
});

// GET /api/v1/services and the answer to a PATCH of it: the idle timeout and every catalog service.
export const ServicesViewSchema = v.object({
  idleMinutes: v.object({
    value: v.number(),
    source: v.picklist(['stored', 'environment', 'default']),
    stored: v.nullable(v.number()),
    fallback: v.number(),
  }),
  services: v.array(ServiceSettingsViewSchema),
  updatedAt: v.string(),
});

export type ServicesView = v.InferOutput<typeof ServicesViewSchema>;

/*
 * The longest the hub waits for a container whose health check is still `starting` while its log
 * shows nothing new, from the start's beginning and again from each new log line (the cap), and the
 * longest it waits in all however recently the log moved (the ceiling), which is also every
 * definition's health check start period, so the daemon keeps the check `starting`, not
 * `unhealthy`, for as long as the hub waits (server/modules/services/definition.ts, start.ts).
 */
export const STARTING_CAP_MS = 10 * 60_000;

export const STARTING_CEILING_MS = 60 * 60_000;

/*
 * The first line of a failed instance's `failure` for the two ways a start ends that the Services
 * page explains on their own (the rest of the failure is the container's last log lines): a
 * container still starting when the cap ran out, and one that exited while it started. The server
 * writes these words and the page reads them with startFailureCause, so they cannot drift apart.
 */
export const startFailureReasons = {
  stillStarting: (capMs: number): string =>
    `It was still starting after ${capMs / 1000} s, the longest the hub waits`,
  exited: 'Its container exited',
  stalled: (capMs: number): string =>
    `It was still starting, and its log showed nothing new for ${capMs / 1000} s`,
} as const;

const STILL_STARTING = /^It was still starting after ([\d.]+) s, the longest the hub waits$/;
const STALLED = /^It was still starting, and its log showed nothing new for ([\d.]+) s$/;

export type StartFailureCause = 'cap' | 'stalled' | 'exited' | 'other';

export type StartFailureReading =
  | { readonly cause: 'cap' | 'stalled'; readonly waitMs: number }
  | { readonly cause: 'exited' | 'other' };

export const readStartFailure = (failure: string): StartFailureReading => {
  const reason = failure.split('\n', 1)[0] ?? '';
  const capSeconds = STILL_STARTING.exec(reason)?.[1];
  if (capSeconds !== undefined) return { cause: 'cap', waitMs: Number(capSeconds) * 1000 };
  const stalledSeconds = STALLED.exec(reason)?.[1];
  if (stalledSeconds !== undefined) {
    return { cause: 'stalled', waitMs: Number(stalledSeconds) * 1000 };
  }
  return { cause: reason === startFailureReasons.exited ? 'exited' : 'other' };
};

export const startFailureCause = (failure: string): StartFailureCause =>
  readStartFailure(failure).cause;

/*
 * What a starting instance shows once its start has waited past the normal window for a service
 * that is still starting (a database replaying its log after a crash can take minutes): how long the
 * start has gone on, and the container's latest log lines, newest last, with the service's own
 * health-check noise left out and the admin password scrubbed. `elapsedMs` is as of the last report
 * (about every 5 s), on the server's clock; a client that shows a running clock counts on from it by
 * its own time since the report arrived, so a client clock set wrong does not skew it.
 */
export const ServiceRecoverySchema = v.object({
  // when the start began
  since: v.string(),
  elapsedMs: v.number(),
  logLines: v.array(v.string()),
});

export type ServiceRecovery = v.InferOutput<typeof ServiceRecoverySchema>;

export const ServiceInstanceViewSchema = v.object({
  id: v.number(),
  service: v.string(),
  version: v.string(),
  // the project the instance is for: every instance is one project's
  projectId: v.number(),
  // the port the daemon publishes it on, stable for the instance's life
  port: v.number(),
  state: v.picklist(serviceStates),
  // the container's last log lines when the last start failed, else null
  failure: v.nullable(v.string()),
  // set only while `starting` and its start has waited past the normal window for a service that is
  // still starting; null otherwise
  recovery: v.nullable(ServiceRecoverySchema),
  // the memory its own configuration sizes it for, in MiB
  memoryMb: v.number(),
  // how many leases (running sessions, open terminals) hold it now
  leases: v.number(),
  // when the idle timer stops it, null while a lease holds it or it is not running
  idleStopAt: v.nullable(v.string()),
  createdAt: v.string(),
  updatedAt: v.string(),
  startedAt: v.nullable(v.string()),
  // when the owner last wiped its data; null when it never was, or once it has started again over
  // its fresh, empty volume
  wipedAt: v.nullable(v.string()),
});

export type ServiceInstanceView = v.InferOutput<typeof ServiceInstanceViewSchema>;
