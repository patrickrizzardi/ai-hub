// cspell:words GCONV
import * as v from 'valibot';
import { LibraryNameSchema } from './LibraryItem';
import { queryNumber } from './queryNumber';

/*
 * The secrets store (server/modules/secrets, migration 69): every key and token the hub holds,
 * sealed with SECRETS_ENCRYPTION_KEY. A secret's value is write-only. The API takes one in and
 * never gives one back: every view below carries what a list, a card or the change log shows (the
 * name, the kind, the dates, what uses it) and never the value or its ciphertext. The one exception
 * is a plain project variable (below), whose view carries its value.
 *
 * Seven kinds:
 *  - model: a Claude account's token. It is created, replaced and named through its account
 *    (Account.ts, /api/v1/accounts), and its name is always the account's name.
 *  - git: the one GitHub token a user has, always named GIT_SECRET_NAME. The hub clones every
 *    project's repository with it, and the git tools (server/modules/worktrees, sessions/hubGit.ts)
 *    fetch, push, and work pull requests, issues and CI with it; no agent holds it.
 *  - project: an environment variable given to every session of one project, so the agents there
 *    can read it. It carries the project and its variable name (envName). A project variable is a
 *    secret unless it is marked `plain` (migration 78): plain configuration, such as a database
 *    name or a region, that is sealed at rest like the rest but is not scrubbed from agent output
 *    and whose value its view shows. A GitHub token, a Claude token and a service password are
 *    always secrets.
 *  - service: the password the hub generated for a project's user on a service it attaches
 *    (ServiceAttachment.ts). Never typed, never listed, never shown: the attachment owns it, and
 *    only the change log names it. It carries its project and no variable name.
 *  - server: the SSH private key of one of a user's servers (Server.ts, migration 102). Written
 *    only through PUT /api/v1/servers/:id/key, never listed, never shown: the server owns it, and
 *    only its public fingerprint (a column of the server) and the change log name it. It carries
 *    no project and no variable name.
 *  - mcp: the API key of one of a user's remote MCP servers (McpServer.ts, migration 129). Written
 *    only through POST and PATCH /api/v1/mcp-servers, never listed, never shown: the server owns it,
 *    and only `hasKey` on the server and the change log name it. It carries no project and no
 *    variable name.
 *  - webhook: the secret GitHub signs a user's webhook deliveries with (migration 2026_12_24_120000;
 *    modules/githubWebhook). One per user, made by the hub when it first registers a webhook, named
 *    WEBHOOK_SECRET_NAME. Never typed, never listed, never shown: only the change log names it. It
 *    carries no project and no variable name.
 */

export const secretKinds = [
  'model',
  'git',
  'project',
  'service',
  'server',
  'mcp',
  'webhook',
] as const;
export type SecretKind = (typeof secretKinds)[number];

// The kinds a list shows and can be filtered on: a service, server, mcp or webhook secret is never listed.
export const listedSecretKinds = ['model', 'git', 'project'] as const;
export type ListedSecretKind = (typeof listedSecretKinds)[number];

// What the change log records. 'assigned' and 'unassigned' are a project moved onto or off an
// account (its name the account's). 'made-plain' and 'made-secret' are a project variable switched
// to plain configuration or back to a secret. Nothing in an event is ever a value.
export const secretEventActions = [
  'created',
  'replaced',
  'renamed',
  'expiry-changed',
  'deleted',
  'imported',
  'tested',
  'assigned',
  'unassigned',
  'made-plain',
  'made-secret',
] as const;
export type SecretEventAction = (typeof secretEventActions)[number];

// A token's Test: a git token's asks GitHub, a Claude token's runs one tiny real turn on it
// (POST /api/v1/accounts/:id/test). Accepted, refused (revoked, expired, wrong, the account on hold),
// or the service could not be reached. A replaced value clears the last result, since it was about
// the old value.
export const secretTestResults = ['accepted', 'refused', 'unreachable'] as const;
export type SecretTestResult = (typeof secretTestResults)[number];

export const GIT_SECRET_NAME = 'GitHub token';
export const WEBHOOK_SECRET_NAME = 'GitHub webhook secret';

// The message of an object schema around a value: valibot's own quotes the input it refused, and
// a body or an item that is not an object may be the value itself. A strict object's unknown key
// gets its own text (its path names the key).
export const objectMessage = (issue: v.BaseIssue<unknown>): string =>
  issue.expected === 'never' ? 'Not a field this takes' : 'Must be an object';

// The longest value the store takes, in UTF-8 bytes: room for a certificate chain or a long PEM
// key, far under the 128 KiB Linux allows one environment variable.
export const SECRET_VALUE_MAX_BYTES = 32_768;

/*
 * A value as it is stored, exactly as given: line breaks and surrounding spaces are kept, since an
 * SSH key or a certificate breaks without them. Refused: one that is empty or only whitespace, one
 * over the cap, and one holding a NUL character (no environment variable can carry it). Every
 * message is fixed text: valibot's own would quote the input, and the input here is the secret.
 */
export const SecretValueSchema = v.pipe(
  v.string('Must be text'),
  v.check((value) => value.trim() !== '', 'Must not be empty'),
  v.maxBytes(SECRET_VALUE_MAX_BYTES, `Must be at most ${SECRET_VALUE_MAX_BYTES} bytes`),
  v.check((value) => !value.includes('\0'), 'Must not contain a NUL character'),
);

/*
 * A token (a GitHub token, a Claude account's token): the value above with its surrounding
 * whitespace taken off, since a token is one word and a line break pasted after it would break the
 * Authorization header or the clone's credential. A project secret's value is kept as given.
 */
export const TokenValueSchema = v.pipe(SecretValueSchema, v.trim());

/*
 * Names a project secret or a service variable may not take, because the sandbox or the CLI depends
 * on them. The agent's environment is built from the project's variables plus PATH and HOME
 * (claude/execute.ts, settings.ts cliEnv); the SDK's `env` option replaces the hub's own, so no
 * name of the hub's configuration ever reaches an agent, and nothing in the launch (execute.ts,
 * confine.ts, sandbox/relay.ts) reads one from the agent's environment. What stays, and why:
 *  - PATH, HOME, TMPDIR, PWD, OLDPWD, SHELL, USER, LOGNAME, LANG, TERM, IFS: the sandbox or the CLI
 *    sets them (confine.ts checks HOME, settings.ts passes PATH), or the shells read them to find
 *    and run commands;
 *  - GCONV_PATH, GLIBC_TUNABLES, LOCPATH and the LD_, LC_ and MALLOC_ families: the C runtime's
 *    loader and locale reads them, and bwrap itself starts outside the sandbox with the agent's
 *    environment, so one of these would run code or bend it there;
 *  - CLAUDE_ and ANTHROPIC_: the CLI reads them, and it holds the account's token, so one could send
 *    it elsewhere (ANTHROPIC_BASE_URL) or swap its config directory (CLAUDE_CONFIG_DIR, which
 *    confine.ts allows only as the SDK's resume directory);
 *  - BUN_ and NODE_: the sandbox relay is a Bun process and the CLI a Node one, and these load
 *    code into them (NODE_OPTIONS, BUN_OPTIONS);
 *  - the proxy variables: the sandbox's one way out, set by its relay (sandbox/relay.ts) over
 *    anything given, so a name here would only be overwritten, and the certificate files, which
 *    decide whom the CLI trusts;
 *  - OTEL_, CCR_, SESSION_INGRESS_URL, BETA_TRACING_ENDPOINT, ENABLE_BETA_TRACING_DETAILED and
 *    USE_STAGING_OAUTH: the bundled CLI reads them to choose where it sends its telemetry, its
 *    session transcript and its sign-in, so one could send what the CLI holds to another endpoint.
 * Matched exactly, and by prefix for the families.
 */
export const PROXY_ENV_NAMES: ReadonlyArray<string> = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
];

export const RESERVED_ENV_NAMES: ReadonlyArray<string> = [
  'PATH',
  'HOME',
  'TMPDIR',
  'PWD',
  'OLDPWD',
  'SHELL',
  'USER',
  'LOGNAME',
  'LANG',
  'TERM',
  'IFS',
  'GCONV_PATH',
  'GLIBC_TUNABLES',
  'LOCPATH',
  ...PROXY_ENV_NAMES,
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'SESSION_INGRESS_URL',
  'BETA_TRACING_ENDPOINT',
  'ENABLE_BETA_TRACING_DETAILED',
  'USE_STAGING_OAUTH',
];
export const RESERVED_ENV_PREFIXES: ReadonlyArray<string> = [
  'CLAUDE_',
  'ANTHROPIC_',
  'LD_',
  'BUN_',
  'NODE_',
  'LC_',
  'MALLOC_',
  'OTEL_',
  'CCR_',
];

export const isReservedEnvName = (name: string): boolean =>
  RESERVED_ENV_NAMES.includes(name) ||
  RESERVED_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));

export const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;

// A project secret's variable name: capital letters, digits and underscores, not starting with a
// digit, at most 128 characters, and not one the hub or the sandbox owns.
export const EnvNameSchema = v.pipe(
  v.string('Must be text'),
  v.maxLength(128, 'Must be at most 128 characters'),
  v.regex(
    ENV_NAME_PATTERN,
    'Must be capital letters, digits and underscores, and not start with a digit',
  ),
  v.check(
    (name) => !isReservedEnvName(name),
    'This name belongs to the hub or the agent sandbox; pick another',
  ),
);

// The friendly name lists and the change log show: one line, trimmed, 1 to 120 characters.
export const SecretNameSchema = LibraryNameSchema;

// The day of an ISO date-time exists in its month (Date would roll 31 February into March).
const isRealDay = (text: string): boolean => {
  const [year = 0, month = 0, day = 0] = text.slice(0, 10).split('-').map(Number);
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
};

// An expiry as an ISO 8601 date-time with its offset, such as 2027-01-31T00:00:00Z. null clears it.
export const ExpiresAtSchema = v.nullable(
  v.pipe(
    v.string('Must be a date'),
    v.isoTimestamp('Must be an ISO 8601 date and time, such as 2027-01-31T00:00:00Z'),
    v.check(isRealDay, 'Must be a real date'),
    v.transform((text) => new Date(text)),
  ),
);

// Whether a project variable is plain configuration (true) or a secret (false).
export const PlainSchema = v.boolean('Must be true or false');

/*
 * What POST /api/v1/secrets takes. Model tokens are not here: they go through their account. A
 * project secret's plain, left out, is false: it is a secret.
 */
export const SecretCreateSchema = v.variant(
  'kind',
  [
    v.object({
      kind: v.literal('git'),
      value: TokenValueSchema,
      expiresAt: v.optional(ExpiresAtSchema, null),
    }),
    v.object({
      kind: v.literal('project'),
      projectId: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
      envName: EnvNameSchema,
      name: SecretNameSchema,
      value: SecretValueSchema,
      expiresAt: v.optional(ExpiresAtSchema, null),
      plain: v.optional(PlainSchema, false),
    }),
  ],
  'Must be an object whose kind is git or project',
);
export type SecretCreate = v.InferOutput<typeof SecretCreateSchema>;

/*
 * What PATCH /api/v1/secrets/:id takes; every field left out keeps what is stored. name renames
 * (project secrets only: a git token's name is fixed, and a model token takes its account's name),
 * value replaces the value (and clears the last Test result; refused for a model token, which is
 * replaced on its account, PATCH /api/v1/accounts/:id; a GitHub token's value is trimmed as
 * TokenValueSchema trims it), expiresAt sets the expiry and null clears it, plain switches a
 * project variable between plain configuration (true) and a secret (false) and is refused for a
 * GitHub token or a Claude token, which are always secrets. At least one field.
 */
export const SecretPatchSchema = v.pipe(
  v.strictObject(
    {
      name: v.optional(SecretNameSchema),
      value: v.optional(SecretValueSchema),
      expiresAt: v.optional(ExpiresAtSchema),
      plain: v.optional(PlainSchema),
    },
    objectMessage,
  ),
  v.check(
    (patch) => Object.values(patch).some((field) => field !== undefined),
    'Give at least one of name, value, expiresAt and plain',
  ),
);
export type SecretPatch = v.InferOutput<typeof SecretPatchSchema>;

export const SECRET_IMPORT_MAX_ITEMS = 200;

/*
 * What POST /api/v1/secrets/import takes: a project and the variables the browser parsed out of a
 * .env file. Each item is judged on its own. 'create' adds a new secret and needs a name; 'replace'
 * replaces the value of the project's secret with that envName and keeps its name and expiry.
 * plain (true or false) marks a created variable plain configuration, and is false when left out;
 * on a replace it sets the variable's flag when given, and keeps it when left out. The items are
 * loosely typed here on purpose, so a bad item is rejected with its reason in the answer instead
 * of failing the whole import; the server validates each one with the schemas above.
 */
export const secretImportPolicies = ['create', 'replace'] as const;
export const SecretImportSchema = v.object(
  {
    projectId: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    items: v.pipe(
      v.array(
        v.object(
          {
            envName: v.string('Must be text'),
            name: v.optional(v.string('Must be text')),
            value: v.unknown(),
            policy: v.picklist(secretImportPolicies, 'Must be create or replace'),
            expiresAt: v.optional(v.unknown()),
            plain: v.optional(v.unknown()),
          },
          objectMessage,
        ),
        'Must be a list',
      ),
      v.minLength(1, 'Give at least one item'),
      v.maxLength(SECRET_IMPORT_MAX_ITEMS, `Give at most ${SECRET_IMPORT_MAX_ITEMS} items`),
    ),
  },
  objectMessage,
);
export type SecretImport = v.InferOutput<typeof SecretImportSchema>;

// What uses a secret: the account that runs on a model token, the projects a git token serves.
export const SecretUserSchema = v.object({
  type: v.picklist(['account', 'project']),
  id: v.number(),
  name: v.string(),
});
export type SecretUser = v.InferOutput<typeof SecretUserSchema>;

/*
 * A secret as every answer shows it. Dates are ISO strings. status is 'expired' once expiresAt has
 * passed, else 'saved'; expiresInDays counts whole days to the expiry, rounded up, so it is 0 or
 * less once expired, and null with no expiry (the client flags 30 days ahead). multiline says the
 * value has line breaks (an SSH key, a certificate). testedAt and testResult are the last Test of a
 * git or Claude token, null before one and after a replace. usedBy is the account or the projects that need it
 * (empty for project secrets: projectId says where they go). plain is true for a project variable
 * that is plain configuration, false for every secret. value is a plain variable's value, exactly
 * as stored, and null for every secret; it is also null for a plain variable whose value will not
 * open with the hub's key, which is entered again to fix.
 */
export const SecretViewSchema = v.object({
  id: v.number(),
  kind: v.picklist(listedSecretKinds),
  name: v.string(),
  projectId: v.nullable(v.number()),
  envName: v.nullable(v.string()),
  multiline: v.boolean(),
  plain: v.boolean(),
  value: v.nullable(v.string()),
  status: v.picklist(['saved', 'expired']),
  expiresAt: v.nullable(v.string()),
  expiresInDays: v.nullable(v.number()),
  lastUsedAt: v.nullable(v.string()),
  testedAt: v.nullable(v.string()),
  testResult: v.nullable(v.picklist(secretTestResults)),
  usedBy: v.array(SecretUserSchema),
  createdAt: v.string(),
  updatedAt: v.string(),
});
export type SecretView = v.InferOutput<typeof SecretViewSchema>;

/*
 * One item of an import's answer, in the order the items were sent. 'created' and 'replaced' carry
 * the secret as it now stands; 'rejected' carries the reason, as text a person can read.
 */
export const SecretImportResultSchema = v.variant('status', [
  v.object({
    envName: v.string(),
    status: v.picklist(['created', 'replaced']),
    secret: SecretViewSchema,
  }),
  v.object({ envName: v.string(), status: v.literal('rejected'), reason: v.string() }),
]);
export type SecretImportResult = v.InferOutput<typeof SecretImportResultSchema>;

/*
 * One line of the change log, newest first. name is the secret's (or account's) name when it
 * happened, previousName its name before a rename, envName a project secret's variable. secretId
 * stays after the secret is deleted, naming nothing. An import writes one 'imported' event per
 * variable, all with the same `at`, so a list can show them as one line.
 */
export const SecretEventViewSchema = v.object({
  id: v.number(),
  secretId: v.nullable(v.number()),
  kind: v.picklist(secretKinds),
  action: v.picklist(secretEventActions),
  name: v.string(),
  previousName: v.nullable(v.string()),
  envName: v.nullable(v.string()),
  projectId: v.nullable(v.number()),
  at: v.string(),
});
export type SecretEventView = v.InferOutput<typeof SecretEventViewSchema>;

// GET /api/v1/secrets/events: a page of the log and the cursor for the next (older) page, null at
// the end.
export const SecretEventPageSchema = v.object({
  events: v.array(SecretEventViewSchema),
  nextBefore: v.nullable(v.number()),
});
export type SecretEventPage = v.InferOutput<typeof SecretEventPageSchema>;

// GET /api/v1/secrets: every secret of the caller, or those of one kind, or one project's.
export const SecretListQuerySchema = v.object({
  kind: v.optional(v.picklist(listedSecretKinds, 'Must be model, git or project')),
  projectId: v.optional(queryNumber('projectId', 1, Number.MAX_SAFE_INTEGER)),
});

// GET /api/v1/secrets/events: newest first, `limit` lines (default 50, at most 200) older than the
// event `before`, optionally one project's or one kind's.
export const SecretEventQuerySchema = v.object({
  projectId: v.optional(queryNumber('projectId', 1, Number.MAX_SAFE_INTEGER)),
  kind: v.optional(
    v.picklist(secretKinds, 'Must be model, git, project, service, server, mcp or webhook'),
  ),
  before: v.optional(queryNumber('before', 1, Number.MAX_SAFE_INTEGER)),
  limit: v.optional(queryNumber('limit', 1, 200), '50'),
});
