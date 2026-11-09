import * as v from 'valibot';
import { EnvNameSchema, SecretNameSchema } from './Secret';
import { serviceIsolations, ServiceInstanceViewSchema, ServiceVersionSchema } from './Services';

/*
 * Service attachments (docs/services.md, "Attachments, databases and credentials";
 * server/modules/services/attachments.ts, migration 76): a project's use of one service version.
 * Attaching makes the project's user and databases on the service and the environment variables its
 * sessions get. The user is named from the project's id (`hub_p<id>`); its password is generated,
 * sealed, and never part of any answer, push or log line: an entry that carries it shows no value.
 *
 * GET    /api/v1/projects/:id/service-attachments          AttachmentView[]
 * POST   /api/v1/projects/:id/service-attachments/preview  AttachInput -> AttachPreview (writes
 *        nothing: what attaching would make, and each name it would refuse, for the dialog's table)
 * POST   /api/v1/projects/:id/service-attachments          AttachInput -> 201 AttachmentView, or
 *        409 / 400 with a `code` (ServicesErrorCode) and, for a refused name, `issues` whose path
 *        names the field (`databases.<i>` or `env.<kind>`)
 * GET    /api/v1/service-attachments                       AttachmentView[], every project's
 * PATCH  /api/v1/service-attachments/:id                   AttachmentPatch -> AttachmentEditResult
 * DELETE /api/v1/service-attachments/:id                   DetachResult, or 409 `attachmentInUse`
 *        while a session of the project holds the instance
 * GET    /api/v1/secrets/service-variables?projectId=      ServiceVariableView[]: the variables
 *        that come from services, for the Secrets page to list read-only beside typed secrets
 * Every change to an attachment reaches the owner's clients as a rowUpdated of kind
 * serviceAttachment, a removal as serviceAttachmentRemoved, and a removed instance (the last
 * attachment of a per-project service detached) as serviceInstanceRemoved to the clients of every
 * account that could see it (Services.ts says who sees an instance).
 */

export const attachmentScopes = ['project', 'session'] as const;
export type AttachmentScope = (typeof attachmentScopes)[number];

// Why an attachment is marked failed (AttachmentView.failureKind).
export const attachmentFailureKinds = ['password', 'provision'] as const;
export type AttachmentFailureKind = (typeof attachmentFailureKinds)[number];

// Which value an environment variable carries.
export const envValueKinds = ['host', 'port', 'user', 'password', 'database', 'url'] as const;
export type EnvValueKind = (typeof envValueKinds)[number];

/*
 * The stable codes a refusal answers with, one per state the attach and edit dialogs show:
 *   serviceDisabled      the service is switched off in Settings › Services
 *   versionNotAllowed    the version is not in the service's allowed list
 *   alreadyAttached      the project already attaches this service and version
 *   databaseNameInvalid  a name the service does not accept (its pattern, a system schema, too long
 *                        to take a session's suffix)
 *   databaseNameCollides a name that equals, extends or is extended by another project's database
 *                        on the same shared server
 *   databaseNameLeftover a name the shared server already holds and no attachment owns (what a
 *                        deleted project left), or one whose scratch names would cover such a name
 *   envNameInvalid       not capital letters, digits and `_`, or listed twice
 *   envNameReserved      a name the sandbox or the CLI owns (shared/validation/Secret.ts)
 *   envNameSecret        a typed project secret already has the name
 *   envNameAttachment    another attachment of the project already has the name
 *   attachmentInUse      a session of the project holds the instance (remove it once it ends)
 *   serviceInUse         settings: the service cannot be switched off while projects attach it
 *   versionInUse         settings: a version cannot leave the list while projects attach it
 *   provisionFailed      attach: the service refused the user or the databases; nothing was kept
 *   editFailed           edit: the service refused the new databases, or did not finish dropping a
 *                        removed one, or the rows failed after the drop; the attachment's rows did
 *                        not change. The message leads with the data: which databases came back
 *                        empty, or that none lost its data, or, when putting the server back failed
 *                        too, that they may be gone and the attachment is marked broken (`failure`)
 *   detachFailed         detach: the service did not finish dropping the databases or the user; it
 *                        was kept, and marked broken when a database is gone or may be
 *   sessionCopyFailed    a launch: the service would not make the session's copies
 * Each of these four says the cause in plain words; the database server's own line, scrubbed, is the
 * error body's `detail` (ErrorResponse.ts).
 *   attachmentBroken     a launch: the attachment's user or databases could not be made (its
 *                        password will not open, the service refuses it); the attachment's failure
 *   sessionScopeNeedsSession  a launch with no session of a project with a session-scoped attachment
 *   databaseNamesOverlap two names of one list that the service counts as one (its definition's
 *                        namesCollide): on MySQL equal, or one extending the other with `_`
 *                        (`shop`, `shop_test`); on Postgres and Dragonfly equal only
 *   startFailed          the instance did not start
 *   entryFixed           a default variable's value kind cannot change, nor a default be removed
 *   databaseFixed        edit: the first database (the one the default variables carry) cannot be
 *                        removed, nor a name the attachment does not have
 *   databaseCarried      edit: a variable still carries a database being removed (the message names
 *                        them); point it at another database or remove it first
 *   versionNotFound      settings: a version added to the allowed list has no tag on the image's
 *                        registry; the message names the tag and the registry, and `issues` the
 *                        version's place in the list
 *   instanceShared       wipe: a project of another account attaches the instance, and a wipe
 *                        would delete its databases too
 */
export const servicesErrorCodes = [
  'serviceDisabled',
  'versionNotAllowed',
  'alreadyAttached',
  'databaseNameInvalid',
  'databaseNameCollides',
  'databaseNameLeftover',
  'envNameInvalid',
  'envNameReserved',
  'envNameSecret',
  'envNameAttachment',
  'attachmentInUse',
  'serviceInUse',
  'versionInUse',
  'provisionFailed',
  'editFailed',
  'detachFailed',
  'sessionCopyFailed',
  'attachmentBroken',
  'sessionScopeNeedsSession',
  'databaseNamesOverlap',
  'startFailed',
  'entryFixed',
  'databaseFixed',
  'databaseCarried',
  'versionNotFound',
  'instanceShared',
] as const;
export type ServicesErrorCode = (typeof servicesErrorCodes)[number];

const DatabaseNameInputSchema = v.pipe(v.string('Must be text'), v.maxLength(64, 'Too long'));

/*
 * What attaching takes. version: one of the service's allowed versions; left out, the first allowed
 * (the newest major by default). databases: 1 to 8 names, the first the default; left out, a slug
 * of the project's name. scope: project (left out) or session. env: new names for the six default
 * variables, by the value each carries; a kind left out keeps its default name (Dragonfly carries no
 * database, so it has no `database` variable).
 */
export const AttachInputSchema = v.strictObject({
  service: v.pipe(v.string(), v.regex(/^[a-z][a-z0-9-]{0,31}$/, 'Not a service')),
  version: v.optional(ServiceVersionSchema),
  databases: v.optional(
    v.pipe(
      v.array(DatabaseNameInputSchema),
      v.minLength(1, 'Name at least one database'),
      v.maxLength(8, 'At most 8 databases'),
    ),
  ),
  scope: v.optional(v.picklist(attachmentScopes, 'Must be project or session'), 'project'),
  env: v.optional(
    v.strictObject({
      host: v.optional(v.string()),
      port: v.optional(v.string()),
      user: v.optional(v.string()),
      password: v.optional(v.string()),
      database: v.optional(v.string()),
      url: v.optional(v.string()),
    }),
    {},
  ),
});
export type AttachInput = v.InferOutput<typeof AttachInputSchema>;

/*
 * What PATCH /service-attachments/:id takes, applied in one go: rename (an entry's variable name,
 * a default's included), add (an extra variable: its name, its kind, for a database or a url which
 * of the attachment's databases by name, the first when left out, and the label the Secrets page
 * shows it under), remove (extras, by id; a default is removed only with the attachment),
 * addDatabases (new names, made on the service before the answer) and removeDatabases (names the
 * attachment has, other than its first: each is dropped on the service with its scratch databases
 * and session copies before the answer; refused while a session of the project holds the instance,
 * and while any variable the attachment ends with still carries one). The service, version and
 * scope are fixed: to change one, attach again and remove this one.
 */
export const AttachmentPatchSchema = v.pipe(
  v.strictObject({
    rename: v.optional(v.array(v.strictObject({ id: v.number(), envName: v.string() }))),
    add: v.optional(
      v.array(
        v.strictObject({
          envName: v.string(),
          carries: v.picklist(envValueKinds),
          database: v.optional(v.string()),
          label: v.optional(v.nullable(SecretNameSchema)),
        }),
      ),
    ),
    remove: v.optional(v.array(v.number())),
    addDatabases: v.optional(v.pipe(v.array(DatabaseNameInputSchema), v.maxLength(8))),
    removeDatabases: v.optional(v.pipe(v.array(DatabaseNameInputSchema), v.maxLength(8))),
  }),
  v.check(
    (patch) => Object.values(patch).some((field) => field !== undefined && field.length > 0),
    'Give at least one change',
  ),
);
export type AttachmentPatch = v.InferOutput<typeof AttachmentPatchSchema>;

export const EnvNameInputSchema = EnvNameSchema;

/*
 * One variable of an attachment. preview is what it reads inside a session's sandbox, with the
 * sandbox port each service usually takes (a launch moves one only when two services want the same
 * port) and the password shown as •••• inside a URL; the password variable itself has none.
 * For a session-scoped attachment the database ends with `_s<session>`, shown as `_s…`.
 */
export const EnvEntryViewSchema = v.object({
  id: v.number(),
  envName: v.string(),
  carries: v.picklist(envValueKinds),
  database: v.nullable(v.string()),
  isDefault: v.boolean(),
  label: v.nullable(v.string()),
  preview: v.nullable(v.string()),
});
export type EnvEntryView = v.InferOutput<typeof EnvEntryViewSchema>;

export const AttachmentViewSchema = v.object({
  id: v.number(),
  projectId: v.number(),
  projectName: v.string(),
  service: v.string(),
  label: v.string(),
  version: v.string(),
  isolation: v.picklist(serviceIsolations),
  scope: v.picklist(attachmentScopes),
  // the project's user on the instance, hub_p<project id>: not a secret
  user: v.string(),
  databases: v.array(v.string()),
  env: v.array(EnvEntryViewSchema),
  // what a client library needs to be told (TLS, a protocol version), as sentences
  notes: v.array(v.string()),
  instance: ServiceInstanceViewSchema,
  // the project's sessions that hold the instance now: a removal waits for them
  sessionsUsing: v.array(v.object({ id: v.string(), name: v.string() })),
  // why the attachment's user or databases could not be made on the instance's last start or
  // launch, scrubbed of every password, or null when they were: the cause alone, a clause ending in
  // a full stop that reads after "could not be made:" ("the server refused the statement (...)."),
  // never what happens next. A launch of the project fails while it is set; other projects are
  // unaffected
  failure: v.nullable(v.string()),
  // which failure, null with it: `password` (its sealed password will not open with the hub's key,
  // so trying again cannot help; only removing and attaching again can), or `provision` (the
  // service refused the user or a database, or an edit or a removal stopped partway; the project's
  // next session start tries once more before its agent runs)
  failureKind: v.nullable(v.picklist(attachmentFailureKinds)),
  lastUsedAt: v.nullable(v.string()),
  createdAt: v.string(),
  updatedAt: v.string(),
});
export type AttachmentView = v.InferOutput<typeof AttachmentViewSchema>;

// PATCH /service-attachments/:id: the attachment as it now stands, and every database the edit
// dropped on the service (a removed name, its scratch databases and session copies), for the UI to
// report; empty when the patch removed none.
export const AttachmentEditResultSchema = v.object({
  ...AttachmentViewSchema.entries,
  dropped: v.array(v.string()),
});
export type AttachmentEditResult = v.InferOutput<typeof AttachmentEditResultSchema>;

const RefusalSchema = v.nullable(
  v.object({ code: v.picklist(servicesErrorCodes), message: v.string() }),
);

// POST .../service-attachments/preview: what the dialog shows before Attach.
export const AttachPreviewSchema = v.object({
  service: v.string(),
  label: v.string(),
  version: v.string(),
  isolation: v.picklist(serviceIsolations),
  scope: v.picklist(attachmentScopes),
  user: v.string(),
  // the caller's other projects on the same shared instance
  sharedWith: v.array(v.string()),
  // a refusal of the whole attach (service off, version not allowed, already attached)
  refusal: RefusalSchema,
  databases: v.array(v.object({ name: v.string(), refusal: RefusalSchema })),
  env: v.array(
    v.object({
      carries: v.picklist(envValueKinds),
      envName: v.string(),
      preview: v.nullable(v.string()),
      refusal: RefusalSchema,
    }),
  ),
  notes: v.array(v.string()),
  // whether the shared server was asked which databases it already holds: `skipped` when it is not
  // running (a preview does not start it) or did not answer, so a leftover refusal
  // (databaseNameLeftover) can still come from the attach, once the server runs
  leftoverCheck: v.picklist(['done', 'skipped']),
});
export type AttachPreview = v.InferOutput<typeof AttachPreviewSchema>;

// DELETE /service-attachments/:id: what went, for the confirmation to report.
export const DetachResultSchema = v.object({
  id: v.number(),
  projectId: v.number(),
  databases: v.array(v.string()),
  user: v.string(),
  variables: v.array(v.string()),
  instanceRemoved: v.boolean(),
});
export type DetachResult = v.InferOutput<typeof DetachResultSchema>;

// A variable from a service, as the Secrets page lists it: read-only there (source 'service'), and
// changed on the project's Credentials tab.
export const ServiceVariableViewSchema = v.object({
  source: v.literal('service'),
  id: v.number(),
  projectId: v.number(),
  envName: v.string(),
  label: v.nullable(v.string()),
  carries: v.picklist(envValueKinds),
  database: v.nullable(v.string()),
  isDefault: v.boolean(),
  preview: v.nullable(v.string()),
  attachment: v.object({
    id: v.number(),
    service: v.string(),
    label: v.string(),
    version: v.string(),
    scope: v.picklist(attachmentScopes),
  }),
  lastUsedAt: v.nullable(v.string()),
  createdAt: v.string(),
  updatedAt: v.string(),
});
export type ServiceVariableView = v.InferOutput<typeof ServiceVariableViewSchema>;
