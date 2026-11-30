import * as v from 'valibot';
import { objectMessage } from './Secret';

// cspell:words unsquashfs magick

/*
 * Toolchains: the programs an agent runs that the image does not ship (docs/toolchains.md,
 * server/modules/toolchains/). The catalog is code, one definition per toolchain; what the owner
 * sets is per toolchain, hub-wide (migration 80): a switch, off until the owner turns it on, and
 * the versions the owner allows, none until the owner adds one. A project picks versions from that
 * list, several of one toolchain at once.
 *
 * Install state is per version, and the cache volume is the truth for an installed one:
 *   notInstalled  nothing at its path; downloaded the first time a project's session uses it, or
 *                 when the owner asks for it now
 *   installing    the hub is downloading, verifying and unpacking it
 *   installed     in the cache, read-only, with its size on disk from its pin
 *   failed        the last install failed (`failure` has the stable code and a plain message); kept
 *                 in the hub's memory until the install is retried or the hub restarts. A folder
 *                 at its path the hub did not install also reads failed (notHubInstall) until its
 *                 files are removed.
 *
 * GET    /api/v1/toolchains                                     ToolchainsView
 * PATCH  /api/v1/toolchains/:toolchain                          ToolchainPatch -> ToolchainView;
 *        switching off while a project picks the toolchain answers 409 toolchainInUse
 * POST   /api/v1/toolchains/:toolchain/versions                 VersionAddInput -> 201
 *        ToolchainVersionAdded, the version looked up at its vendor first; 400 versionNotFound
 *        when the vendor answers that it has no such version, 409 versionAlreadyAllowed or
 *        tooManyVersions
 * POST   /api/v1/toolchains/:toolchain/check-version            VersionCheckInput ->
 *        ToolchainVersionCheck: the same lookup, with nothing saved and no row pushed (the Add
 *        version dialog asks as the owner types); the refusals of an add that come before its
 *        lookup (400 versionInvalid, 409 versionAlreadyAllowed or tooManyVersions) answer the same
 * DELETE /api/v1/toolchains/:toolchain/versions/:version        ToolchainView; the version leaves
 *        the allowed list and its files stay; 409 versionInUse while a project picks it
 * POST   /api/v1/toolchains/:toolchain/versions/:version/install  202 ToolchainView with the
 *        version installing (or installed, when it already was); the end arrives as a rowUpdated
 *        of kind toolchain. Also the retry of a failed install. 409 versionNotAllowed for a version
 *        not on the list
 * DELETE /api/v1/toolchains/:toolchain/versions/:version/files  ToolchainView, the version's
 *        install deleted; 409 versionHeld while a running session holds it, versionInstalling while
 *        it installs
 * GET    /api/v1/projects/:id/toolchains                        ProjectToolchainsView
 * GET    /api/v1/projects/:id/toolchains/missing                ProjectMissingToolchainsView: the
 *        toolchains the project's repo needs that no pick covers (below); 409 repoUnreadable when the
 *        hub cannot read the repo's default branch, never an empty list in its place
 * PUT    /api/v1/projects/:id/toolchains                        ProjectToolchainsInput ->
 *        ProjectToolchainsView; 409 toolchainDisabled or versionNotAllowed for a pick the settings
 *        do not allow
 * An agent asks for a toolchain with the tool toolchain_request (server/modules/sessions/
 * toolchainRequests.ts): a request to attach one allowed version of one toolchain to the project of
 * its own session, which the owner approves or rejects in the Inbox (a library change of kind
 * toolchain, LibraryChange.ts); approving it adds the pick the PUT below makes. Every agent may ask
 * unless the owner switched it off for that agent (an owner-only setting, not a tool-list entry):
 * GET /api/v1/agents/:id/toolchain-request-setting   ToolchainRequestSetting; 404 for another
 *        user's agent
 * PUT /api/v1/agents/:id/toolchain-request-setting   ToolchainRequestSettingPut ->
 *        ToolchainRequestSetting, applied at once. Turning it off withdraws the agent's waiting
 *        requests (status withdrawn, each pushed as a libraryChange row, the agent told by a hub
 *        message) and lists their ids in `withdrawnRequestIds`; turning it on lists none
 * 400 for a bad body, naming the field in `issues`.
 * A version in a path is its canonical form, as the views list it (Python's `+` stays as it is).
 * Every change to a toolchain's row (settings, an install starting or ending, files removed, the
 * projects that pick a version) reaches every signed-in client as a rowUpdated of kind toolchain;
 * a project's picks reach its owner's clients as one of kind projectToolchains.
 */

// A toolchain's catalog key (a definition's name).
export const TOOLCHAIN_NAME = /^[a-z][a-z0-9-]{0,31}$/;

// The widest form any toolchain's version takes, which is also the path segment the cache allows
// (server/modules/toolchains/paths.ts); each definition narrows it to its own canonical form.
export const TOOLCHAIN_VERSION = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$/;

export const MAX_TOOLCHAIN_VERSIONS = 20;

export const toolchainInstallStates = [
  'notInstalled',
  'installing',
  'installed',
  'failed',
] as const;

export type ToolchainInstallState = (typeof toolchainInstallStates)[number];

/*
 * Why an install failed, as ToolchainVersionView.failure.code:
 *   versionNotFound   the vendor has no such release (a version saved unverified that does not exist)
 *   checksumMismatch  a download's digest (sha256, or sha512 for npm's) is not the vendor's or the
 *                     definition's pin; nothing was unpacked
 *   unverifiable      the vendor publishes no checksum for it, or its length is not what the vendor
 *                     or the download itself declared
 *   hostRefused       the vendor sent the download to a host the definition does not list
 *   vendorFailed      the vendor did not answer, answered an error, or the download broke off
 *   archiveRefused    tar, xz, unsquashfs or the zip reader refused the archive, or it holds
 *                     something an install may not
 *   notHubInstall     a folder at the install's path that the hub did not install; remove its files
 *   noDiskSpace       the cache volume ran out of space
 *   installFailed     anything else; the hub's log has the details
 */
export const toolchainFailureCodes = [
  'versionNotFound',
  'checksumMismatch',
  'unverifiable',
  'hostRefused',
  'vendorFailed',
  'archiveRefused',
  'notHubInstall',
  'noDiskSpace',
  'installFailed',
] as const;

export type ToolchainFailureCode = (typeof toolchainFailureCodes)[number];

/*
 * The stable codes a refusal from the toolchains routes answers with (ErrorResponse.ts `code`), the
 * failure codes above among them, for an install that fails while a caller waits on it:
 *   unknownToolchain       no toolchain of that name in the catalog (404; 400 inside a body)
 *   versionInvalid         not in the toolchain's version form (400)
 *   projectNotFound        no project of that id is the caller's (404)
 *   versionAlreadyAllowed  the version is already on the allowed list (409)
 *   tooManyVersions        the list holds MAX_TOOLCHAIN_VERSIONS already (409)
 *   toolchainInUse         the switch cannot go off while projects pick the toolchain (409)
 *   versionInUse           a version cannot leave the list while projects pick it (409)
 *   versionNotAllowed      not on the toolchain's allowed list (409)
 *   versionAlreadyPicked   the project has the version attached already (409; an approved toolchain
 *                          request for it)
 *   toolchainDisabled      a pick of a toolchain that is switched off (409)
 *   versionHeld            files cannot be removed while a running session holds the version (409)
 *   versionInstalling      files cannot be removed while the version installs (409)
 *   repoUnreadable         the hub cannot read the project's default branch to see what it needs
 *                          (409): the project is not ready or not the hub's checkout, it has no
 *                          default branch yet, or git failed; `error` says which
 */
export const toolchainsErrorCodes = [
  'unknownToolchain',
  'versionInvalid',
  'projectNotFound',
  'versionAlreadyAllowed',
  'tooManyVersions',
  'toolchainInUse',
  'versionInUse',
  'versionNotAllowed',
  'versionAlreadyPicked',
  'toolchainDisabled',
  'versionHeld',
  'versionInstalling',
  'repoUnreadable',
  ...toolchainFailureCodes,
] as const;

export type ToolchainsErrorCode = (typeof toolchainsErrorCodes)[number];

export const ToolchainVersionSchema = v.pipe(
  v.string(),
  v.regex(
    TOOLCHAIN_VERSION,
    'A version is letters, digits, ".", "+", "_" and "-", at most 64, starting with a letter or digit',
  ),
);

// PATCH /api/v1/toolchains/:toolchain: the switch. An unknown field is refused.
export const ToolchainPatchSchema = v.strictObject({ enabled: v.boolean() });

export type ToolchainPatch = v.InferOutput<typeof ToolchainPatchSchema>;

// POST /api/v1/toolchains/:toolchain/versions: one version, in the toolchain's canonical form.
export const VersionAddInputSchema = v.strictObject({ version: ToolchainVersionSchema });

export type VersionAddInput = v.InferOutput<typeof VersionAddInputSchema>;

// POST /api/v1/toolchains/:toolchain/check-version: the version an add would send.
export const VersionCheckInputSchema = VersionAddInputSchema;

export type VersionCheckInput = VersionAddInput;

/*
 * Whether a version is at its vendor, looked up as an add would look it up (the same cache and
 * deadline): `found`, `notFound` (an add is refused with versionNotFound), or `unverified` (the
 * vendor could not be asked just now; an add saves the version unchecked). `vendor` is where it
 * was looked up, as the owner reads it.
 */
export const ToolchainVersionCheckSchema = v.object({
  status: v.picklist(['found', 'notFound', 'unverified']),
  vendor: v.string(),
});

export type ToolchainVersionCheck = v.InferOutput<typeof ToolchainVersionCheckSchema>;

export const ToolchainFailureSchema = v.object({
  code: v.picklist(toolchainFailureCodes),
  // what happened, in plain words, safe to show (a checksum mismatch names both sums)
  message: v.string(),
  // when the install failed; null for a state read from the disk (notHubInstall)
  at: v.nullable(v.string()),
});

export type ToolchainFailure = v.InferOutput<typeof ToolchainFailureSchema>;

export const ToolchainVersionViewSchema = v.object({
  version: v.string(),
  // on the allowed list; false for an install left in the cache after its version left the list,
  // listed so its files can be removed
  allowed: v.boolean(),
  // whether the vendor listed it when it was added, or an install has since proved it; false when
  // the vendor could not be asked; null when it is not on the list
  verified: v.nullable(v.boolean()),
  state: v.picklist(toolchainInstallStates),
  // installed only: the install's size on disk, from its pin
  diskBytes: v.nullable(v.number()),
  // installed only
  installedAt: v.nullable(v.string()),
  // failed only
  failure: v.nullable(ToolchainFailureSchema),
  // the projects that pick it, by name
  usedBy: v.array(v.object({ projectId: v.number(), name: v.string() })),
});

export type ToolchainVersionView = v.InferOutput<typeof ToolchainVersionViewSchema>;

export const ToolchainViewSchema = v.object({
  toolchain: v.string(),
  label: v.string(),
  // who builds what the hub downloads, as the owner reads it ("nodejs.org")
  vendor: v.string(),
  enabled: v.boolean(),
  // the allowed versions in the order they were added, then installs left from versions that are
  // no longer allowed
  versions: v.array(ToolchainVersionViewSchema),
  // the installed versions' sizes on disk, summed
  diskBytes: v.number(),
  // when the owner last changed this toolchain's settings, null when never
  updatedAt: v.nullable(v.string()),
  // orders rows about installs, which do not move updatedAt: it grows with every install start,
  // end or failure, failure forgotten and file removal of this toolchain, and a restarted hub's
  // rows start above every earlier run's. Of two rows of one toolchain the larger is the newer,
  // whichever arrived first; equal means no install change between them (settings order those by
  // updatedAt)
  installRevision: v.number(),
});

export type ToolchainView = v.InferOutput<typeof ToolchainViewSchema>;

/*
 * One tool the image ships ("Built into the image" on the page), with the version the hub read from
 * it when it started. Either `version` or `error` is set: a tool whose version could not be read
 * (not found, no answer, unreadable output) has a null version and says why in `error`, which is
 * plain words safe to show.
 */
export const ImageToolViewSchema = v.object({
  // the tool's stable key: bun, git, curl, magick
  tool: v.string(),
  // as the owner reads it: Bun, git, curl, ImageMagick
  label: v.string(),
  version: v.nullable(v.string()),
  error: v.nullable(v.string()),
});

export type ImageToolView = v.InferOutput<typeof ImageToolViewSchema>;

// GET /api/v1/toolchains: every catalog toolchain in the catalog's order, the cache's total, and the
// image's own tools with their versions.
export const ToolchainsViewSchema = v.object({
  toolchains: v.array(ToolchainViewSchema),
  // every toolchain's diskBytes, summed
  diskBytes: v.number(),
  // Bun, git, curl and ImageMagick, in that order, read once when the hub starts
  imageTools: v.array(ImageToolViewSchema),
});

export type ToolchainsView = v.InferOutput<typeof ToolchainsViewSchema>;

/*
 * The answer to adding a version: the toolchain's row as it now stands, and the version's lookup.
 * `verified` false means the vendor could not be asked just now (no answer within 5 seconds, a rate
 * limit, an error): the version is saved, and its first install says whether it exists. `vendor`
 * is where it was looked up, as the owner reads it.
 */
export const ToolchainVersionAddedSchema = v.object({
  ...ToolchainViewSchema.entries,
  checked: v.object({ version: v.string(), verified: v.boolean(), vendor: v.string() }),
});

export type ToolchainVersionAdded = v.InferOutput<typeof ToolchainVersionAddedSchema>;

export const ToolchainPickSchema = v.strictObject({
  toolchain: v.pipe(v.string(), v.regex(TOOLCHAIN_NAME, 'Not a toolchain')),
  version: ToolchainVersionSchema,
});

export type ToolchainPick = v.InferOutput<typeof ToolchainPickSchema>;

// PUT /api/v1/projects/:id/toolchains: every pick the project keeps, replacing the whole list; an
// empty list picks none. Each must be an allowed version of a toolchain that is switched on.
export const ProjectToolchainsInputSchema = v.strictObject({
  picks: v.pipe(
    v.array(ToolchainPickSchema),
    v.maxLength(100, 'At most 100 picks'),
    v.check(
      (picks) =>
        new Set(picks.map((pick) => `${pick.toolchain} ${pick.version}`)).size === picks.length,
      'A version is picked twice',
    ),
  ),
});

export type ProjectToolchainsInput = v.InferOutput<typeof ProjectToolchainsInputSchema>;

export const ProjectToolchainsViewSchema = v.object({
  projectId: v.number(),
  // by toolchain in the catalog's order, then by when each was picked
  picks: v.array(v.object({ toolchain: v.string(), version: v.string() })),
});

export type ProjectToolchainsView = v.InferOutput<typeof ProjectToolchainsViewSchema>;

/*
 * GET /api/v1/projects/:id/toolchains/missing: the toolchains a project's repo needs that the project
 * has no pick of (any version counts as attached). Read from the root of the default branch in the
 * hub's repository, never deeper:
 *   Cargo.toml -> rust, package.json -> node, pyproject.toml -> python, go.mod -> go.
 * A package.json asks for node unless the repo is Bun-only: `bun.lock` or `bun.lockb` at the root and
 * no `engines.node` and no `.nvmrc` (the image ships Bun). `missing` is empty when nothing is missing, in the catalog's
 * order; `commit` is the default branch's tip that was read.
 */
export const MissingToolchainSchema = v.object({
  // the catalog name, as a pick names it
  toolchain: v.string(),
  // the catalog's label, as the owner reads it ("Rust")
  label: v.string(),
  // the root file that asks for it ("Cargo.toml")
  file: v.string(),
});

export type MissingToolchain = v.InferOutput<typeof MissingToolchainSchema>;

export const ProjectMissingToolchainsViewSchema = v.object({
  projectId: v.number(),
  commit: v.string(),
  missing: v.array(MissingToolchainSchema),
});

export type ProjectMissingToolchainsView = v.InferOutput<typeof ProjectMissingToolchainsViewSchema>;

export const ToolchainRequestSettingPutSchema = v.strictObject(
  { canAsk: v.boolean('Must be true or false') },
  objectMessage,
);

export type ToolchainRequestSettingPut = v.InferOutput<typeof ToolchainRequestSettingPutSchema>;

export const ToolchainRequestSettingSchema = v.object({
  agentId: v.number(),
  // the owner's switch for this agent: false once switched off
  canAsk: v.boolean(),
  // when it was switched off; null while it is on
  optedOutAt: v.nullable(v.string()),
  // the requests this call withdrew
  withdrawnRequestIds: v.array(v.number()),
});

export type ToolchainRequestSetting = v.InferOutput<typeof ToolchainRequestSettingSchema>;
