import * as v from 'valibot';
import { objectMessage } from './Secret';

/*
 * Remote MCP servers (server/modules/mcp, migration 129): hosted MCP servers (Meshy first) the
 * owner adds and attaches to agents. The hub itself is the MCP client: it connects to the server
 * over Streamable HTTP with `Authorization: Bearer <key>` and offers the server's tools to an
 * agent's run as `mcp__<name>__<tool>`, so the key never enters the agent's sandbox. Everything
 * here is the signed-in user's own; another user's server answers 404 as one that does not exist.
 *
 * GET    /api/v1/mcp-servers             McpServerView[]
 * POST   /api/v1/mcp-servers             McpServerCreate -> 201 McpServerView
 * PATCH  /api/v1/mcp-servers/:id         McpServerPatch -> McpServerView. A new url, key or OAuth
 *        sign-in clears the last Test (it was about the old address or sign-in)
 * DELETE /api/v1/mcp-servers/:id         204: the server, its key and its agent attachments gone
 * POST   /api/v1/mcp-servers/:id/test    no body -> McpTestResult. Connects with the stored key (or an
 *        access token fresh from the OAuth sign-in),
 *        lists the tools, stores testedAt and testResult on the server and pushes its row. A server
 *        that cannot be reached or refuses the key is a 200 with ok false and `error`, not an HTTP
 *        error
 *
 * Addresses on the hub host itself are refused: a url (POST, PATCH, and POST /api/v1/mcp-oauth/discover)
 * that is, or names, a loopback address (127.0.0.0/8, ::1, localhost names), a link-local one
 * (169.254.0.0/16 with the cloud metadata address, fe80::/10) or the unspecified one is a 400
 * `refused: <host> is ...`. The same holds for every request the hub then makes (connect, OAuth
 * discovery, registration, token calls), name resolution and redirects included: those fail with the
 * same text (a Test says it as `error`, discover and Connect as a 400). LAN and gateway addresses are allowed.
 *
 * Attaching to agents: an agent's REST update (PUT /api/v1/agents/:id) takes `mcpServerIds`, the
 * whole list (replacing; left out, the agent keeps its servers), and an agent's view returns it (Agent.ts). A
 * library change request for an agent carries it too (write_agent's mcpServerIds).
 *
 * Sign-in is one of three: none, an API key, or OAuth (migration 146). OAuth is a client ID, client
 * secret and refresh token the owner pastes once (`oauth` on POST and PATCH): the hub finds the token
 * endpoint through the server's OAuth metadata (RFC 9728 and 8414), renews the short-lived access
 * token by itself (a few minutes before it expires, and once more on a 401), saves the refresh token
 * the server rotates in the same write as the access token, and serialises the renewal per server so
 * concurrent turns share one. The client secret, refresh token and access token are sealed in one
 * secret of kind `mcp`, write-only like the key; the one thing shown is `auth` and the client ID.
 * A renewal the token endpoint refuses is a failed Test (and a server the turn tells the agent it
 * could not reach), with a message that says to sign in again and paste a new refresh token. Setting
 * `oauth` clears the key and setting `apiKey` clears the OAuth sign-in; sending both non-null is a
 * 400 that names both. `oauth` (the pasted client ID, secret and refresh token) stays for a server
 * whose tokens the owner got elsewhere; the browser sign-in below is the way to get them from the hub.
 *
 * Browser sign-in ("Connect", migration 148): the owner saves the server with its `oauthSettings`
 * (PATCH or POST), then POST /api/v1/mcp-servers/:id/oauth/start answers the provider's address,
 * which the client opens; the provider sends the browser to GET /api/v1/mcp-oauth/callback, which
 * stores the tokens and sends the browser on to /settings/mcp. Any server that speaks OAuth 2.0
 * authorization code with PKCE works, found through its metadata (RFC 9728, 8414) or the addresses
 * typed in the settings, with a client the owner entered or one registered on the spot (RFC 7591).
 * The callback address the owner registers in the provider's app is GET /api/v1/mcp-oauth/redirect-uri:
 * https://<the hub's name>/api/v1/mcp-oauth/callback, or http://localhost:<port>/... when the hub is
 * opened on a loopback name. Slack accepts only https, so Connect for Slack needs the hub's https
 * name; Google accepts https or http on localhost. GET /api/v1/mcp-servers/:id/oauth is the status
 * (connected, when an unfinished Connect expires). Client credentials and tokens are written only by
 * a callback that succeeded, never by start: a failed or abandoned Connect leaves a working sign-in
 * as it was. How the last Connect that came back ended is oauthConnectResult in the view, pushed with
 * the row on a success and on a failure.
 *
 *
 * Runs on an SSH server (migration 150, modules/mcp/tunnel.ts): instead of `url`, POST and PATCH take
 * `ssh: { serverId, port, path }`, an MCP service that listens on the loopback of one of the owner's
 * servers (a server of /api/v1/servers, Server.ts). The hub reaches it through a port forward on
 * that server's own SSH connection (the stored key, the confirmed host key, the address policy and the
 * owner's SSH switch all apply, as for the ssh tool), so nothing on the network is opened, no key is
 * added and the service stays bound to 127.0.0.1. The agent gets the service's tools as
 * `mcp__<name>__<tool>` and nothing else: no shell, no SSH grant is needed and none is given. Such a
 * server holds no API key and no OAuth sign-in (the service has none): POST with `ssh` and a key or
 * `oauth` is a 400, so is its oauth/start (a Connect), and PATCH `ssh` deletes a stored key or sign-in, as setting one sign-in deletes
 * the other. PATCH `url` turns a tunnelled server back into a hosted one. `url` in the view is what
 * the hub sends requests to: the https address, or for a tunnelled server the derived
 * http://127.0.0.1:<port><path> (shown, never typed). The server must be the owner's (404 as one
 * that does not exist), have a key, a confirmed host key and the owner's SSH switch on when it is
 * saved (409 naming what is missing); a server that has one in use cannot be deleted (409 naming the
 * MCP servers that run on it). Where an image comes back from a tool as JSON text
 * `{ "mimeType": "image/png", "data": "<base64>" }` the agent gets an image block instead
 * (modules/mcp/imageBlocks.ts).
 *
 * The API key is write-only and Bearer only. It is sealed in the secrets store as a secret of kind
 * `mcp` (Secret.ts), created, replaced and deleted only through these routes (the generic secret
 * routes refuse it), and opened only on the hub's server side, for a Test and for a turn's
 * connection. No answer, list, push, log line or agent-side environment carries it; the one thing
 * shown of it is `hasKey`. Custom header names are not supported.
 *
 * A database (migration 2026_12_26_213007, modules/mcp/database): instead of `url` or `ssh`, POST and
 * PATCH take `database`, a Postgres, MySQL or Redis the hub itself reads for the attached agents:
 *   { kind: 'postgres' | 'mysql' | 'redis', host, port, name?, username?, password?, tls, caPem?,
 *     bastionServerId? }
 * `name` is the database (Redis: its number, "0" to "999"), left out for the server's default.
 * `username` is required for Postgres and MySQL (400 without it); for Redis it may be left out or
 * null: the hub then sends the password alone (the legacy AUTH <password>), and the view shows
 * `username: null`. An empty string is a 400, not "none".
 * `tls` true verifies the server's certificate against the system's authorities and `caPem`, a
 * public CA certificate in PEM (an RDS one); false sends the login in the clear, and a MySQL 8 login
 * on the caching_sha2_password plugin that the server has not cached yet (its first login after a
 * server start) is refused over it, because completing that login without TLS would fetch the
 * server's RSA key over the open connection, where anyone on the path could substitute theirs; the
 * error says to turn TLS on. `bastionServerId`
 * is one of the owner's SSH servers (the same rules as `ssh`: the owner's, SSH switch on, a key, a
 * confirmed host key; 409 naming what is missing): the hub then reaches `host` through that
 * server, which resolves it, so a database on a private network needs no other opening. The host
 * is a name or IPv4 address, nothing else. The password is write-only like an API key: sealed as a
 * secret of kind `mcp`, shown only as `database.hasPassword`; on PATCH it replaces the stored one,
 * null removes it, left out keeps it. A PATCH `database` replaces the whole configuration; it is
 * refused (409) for a server that is not a database, and `url`, `ssh`, `apiKey` and `oauth` are
 * refused (409) for a database. `url` in the view is the derived <kind>://<host>:<port>, never a
 * login. A database cannot be saved with the same name as another server (409) and an SSH server a
 * database goes through cannot be deleted (409 naming the entry). The agent sees one tool,
 * `mcp__<name>__query`: { query: string } (SQL for Postgres and MySQL, one command for Redis), read
 * only. Every call is limited by the hub, whatever the session does: it is stopped at 60 seconds
 * (cancelled on the database too), and an answer holds at most 500 rows and 256 KB, cut with
 * `truncated: true`. The write line is the login's own grants (the owner makes it read-only, or
 * points at a replica); the hub also opens a read-only transaction and, for Redis, allows read
 * commands only. A Test connects, reads one trivial value and stores the answer (a database that is
 * down is a 200 with ok false and the reason, and never delays a turn: a turn connects to nothing,
 * each call connects for itself and reports its own failure).
 *
 * A server that is added, changed, tested, or whose attached agents changed reaches the owner's
 * clients as a rowUpdated message of kind mcpServer carrying the McpServerView (RowUpdated.ts); a
 * delete is not pushed.
 */

export const MCP_SERVER_NAME_PATTERN = /^[a-z][a-z0-9_]{0,30}$/;
// the hub's own tools are the server `hub`; no remote server may take its prefix
export const HUB_MCP_NAME = 'hub';
export const MCP_URL_MAX = 2048;
export const MCP_API_KEY_MAX = 4096;

/*
 * The name is the tool prefix (`mcp__<name>__<tool>`): a lowercase letter then up to 30 lowercase
 * letters, digits or underscores, at most 31 characters. Two consecutive underscores are refused
 * because the agent's CLI splits a tool's name on them, so `a__b` would be read as server `a`;
 * `hub` is refused because it is the name of the hub's own tools.
 */
export const McpServerNameSchema = v.pipe(
  v.string('Must be text'),
  v.regex(
    MCP_SERVER_NAME_PATTERN,
    'Must start with a lowercase letter, then lowercase letters, digits and "_", at most 31 characters',
  ),
  v.check((name) => !name.includes('__'), 'Must not contain two underscores in a row'),
  v.check((name) => name !== HUB_MCP_NAME, `"${HUB_MCP_NAME}" is the name of the hub's own tools`),
);

// Why a url is not one the hub connects to, or null: https only, no user:password, no whitespace.
export const mcpUrlProblem = (url: string): string | null => {
  if (url.length > MCP_URL_MAX) return `Must be at most ${MCP_URL_MAX} characters`;
  if (/\s/.test(url)) return 'Must not contain spaces';
  const parsed = URL.parse(url);
  if (parsed === null) return 'Must be a web address such as https://mcp.example.com/mcp';
  if (parsed.protocol !== 'https:') return 'Must start with https://';
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    url.slice(8).split(/[/?#]/)[0]?.includes('@')
  ) {
    return 'Must not contain a user name or password; the key goes in the API key field';
  }
  return null;
};

export const McpServerUrlSchema = v.pipe(
  v.string('Must be text'),
  v.trim(),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const problem = mcpUrlProblem(dataset.value);
    if (problem !== null) addIssue({ message: problem });
  }),
);

/*
 * The key as sent: text, not empty, one line of visible characters (it becomes a header value). Every
 * message is fixed text: valibot's own would quote the input, and the input here is the secret.
 */
export const McpApiKeySchema = v.pipe(
  v.string('Must be text'),
  v.trim(),
  v.minLength(1, 'Must not be empty'),
  v.maxLength(MCP_API_KEY_MAX, `Must be at most ${MCP_API_KEY_MAX} characters`),
  v.regex(/^[!-~]+$/, 'Must be one line of letters, digits and punctuation, no spaces'),
);

/*
 * An OAuth sign-in as pasted: the client ID, the client secret and a refresh token, each one line
 * of visible characters, not empty. The messages are fixed text (the secret and the token are in
 * these fields), and each issue's path names the field.
 */
const McpOAuthValueSchema = v.pipe(
  v.string('Must be text'),
  v.trim(),
  v.minLength(1, 'Must not be empty'),
  v.maxLength(MCP_API_KEY_MAX, `Must be at most ${MCP_API_KEY_MAX} characters`),
  v.regex(/^[!-~]+$/, 'Must be one line of letters, digits and punctuation, no spaces'),
);
export const McpOAuthSchema = v.strictObject(
  {
    clientId: McpOAuthValueSchema,
    clientSecret: McpOAuthValueSchema,
    refreshToken: McpOAuthValueSchema,
  },
  objectMessage,
);
export type McpOAuth = v.InferOutput<typeof McpOAuthSchema>;

/*
 * Browser sign-in ("Connect", migration 148, modules/mcp/oauthConnect.ts): one generic OAuth 2.0
 * authorization code flow with PKCE (S256), for any server that speaks it. Provider differences are
 * these settings, never code:
 *   scope           sent as `scope` (Slack user flow: the scopes; Notion needs none)
 *   extraParams     added to the authorize address (Google: access_type=offline, prompt=consent)
 *   authorizeUrl, tokenUrl   typed when the server publishes no OAuth metadata (both or neither)
 *   registrationUrl typed when it does not advertise dynamic client registration either
 *   tokenPath       dotted path to the object that holds access_token, refresh_token and expires_in
 *                   in the code exchange's answer when it is nested (Slack's user flow: authed_user)
 * They are saved on the server when a Connect succeeds, and read back in McpServerView.oauthSettings.
 */
export const mcpOAuthFailureCodes = [
  'provider_denied',
  'state_invalid',
  'server_changed',
  'token_refused',
  'no_refresh_token',
  'not_saved',
] as const;
export type McpOAuthFailureCode = (typeof mcpOAuthFailureCodes)[number];

export const MCP_OAUTH_PARAM_MAX = 20;
export const MCP_OAUTH_TEXT_MAX = 1000;
// the flow's own parameters: an extra one named like these could weaken it, so it is refused
export const MCP_OAUTH_RESERVED_PARAMS: ReadonlyArray<string> = [
  'response_type',
  'client_id',
  'client_secret',
  'redirect_uri',
  'state',
  'scope',
  'code_challenge',
  'code_challenge_method',
  'code_verifier',
  'resource',
  'grant_type',
  'code',
];

const OAuthScopeSchema = v.pipe(
  v.string('Must be text'),
  v.trim(),
  v.minLength(1, 'Must not be empty'),
  v.maxLength(MCP_OAUTH_TEXT_MAX, `Must be at most ${MCP_OAUTH_TEXT_MAX} characters`),
  v.regex(/^[\x21-\x7E]+( [\x21-\x7E]+)*$/, 'Must be scopes separated by single spaces'),
);

export const McpOAuthExtraParamsSchema = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, 'Must be a parameter name such as access_type'),
      v.check(
        (name) => !MCP_OAUTH_RESERVED_PARAMS.includes(name.toLowerCase()),
        'Is set by the sign-in itself (or has its own field) and cannot be added',
      ),
    ),
    v.pipe(
      v.string('Must be text'),
      v.maxLength(MCP_OAUTH_TEXT_MAX, `Must be at most ${MCP_OAUTH_TEXT_MAX} characters`),
      v.regex(/^[^\x00-\x1F\x7F]*$/, 'Must be one line'),
    ),
  ),
  v.check(
    (params) => Object.keys(params).length <= MCP_OAUTH_PARAM_MAX,
    `At most ${MCP_OAUTH_PARAM_MAX} extra parameters`,
  ),
);

const OAuthTokenPathSchema = v.pipe(
  v.string('Must be text'),
  v.trim(),
  v.regex(
    /^[A-Za-z0-9_-]{1,64}(\.[A-Za-z0-9_-]{1,64}){0,4}$/,
    'Must be a dotted path such as authed_user',
  ),
);

export const McpOAuthSettingsSchema = v.pipe(
  v.strictObject(
    {
      scope: v.nullable(OAuthScopeSchema),
      extraParams: McpOAuthExtraParamsSchema,
      authorizeUrl: v.nullable(McpServerUrlSchema),
      tokenUrl: v.nullable(McpServerUrlSchema),
      registrationUrl: v.nullable(McpServerUrlSchema),
      tokenPath: v.nullable(OAuthTokenPathSchema),
    },
    objectMessage,
  ),
  v.forward(
    v.check(
      (settings) => (settings.authorizeUrl === null) === (settings.tokenUrl === null),
      'The authorize and token addresses go together: give both or neither',
    ),
    ['tokenUrl'],
  ),
);
export type McpOAuthSettings = v.InferOutput<typeof McpOAuthSettingsSchema>;

/*
 * How the last Connect that came back ended: `at` is ISO text; when ok is false, reason is one of
 * mcpOAuthFailureCodes and detail is one line of what the provider said, cut to 200 characters and
 * scrubbed of every secret (null when it said nothing).
 */
export const McpConnectResultSchema = v.object({
  at: v.string(),
  ok: v.boolean(),
  reason: v.nullable(v.picklist(mcpOAuthFailureCodes)),
  detail: v.nullable(v.string()),
});
export type McpConnectResult = v.InferOutput<typeof McpConnectResultSchema>;

/*
 * POST /api/v1/mcp-servers/:id/oauth/start: the owner's Connect, with the settings the server has
 * saved (PATCH oauthSettings). Both fields are optional and are the client, which is stored only
 * when the Connect succeeds:
 *   clientId        left out: the hub registers a client with the server (RFC 7591) and fails when
 *                   the server offers no registration. Given with clientSecret: that client.
 *                   Given alone: a public client, or, when it is the client ID the server already
 *                   holds, the secret the server already holds (so a form can resend the shown ID
 *                   and leave the secret blank).
 */
export const McpOAuthStartSchema = v.pipe(
  v.strictObject(
    {
      clientId: v.optional(McpOAuthValueSchema),
      clientSecret: v.optional(McpOAuthValueSchema),
    },
    objectMessage,
  ),
  v.forward(
    v.check(
      (body) => body.clientSecret === undefined || body.clientId !== undefined,
      'A client secret needs its client ID',
    ),
    ['clientSecret'],
  ),
);
export type McpOAuthStart = v.InferOutput<typeof McpOAuthStartSchema>;

// The answer to start: the provider's page, which the client opens (window.location).
export const McpOAuthStartedSchema = v.object({ authorizeUrl: v.string() });
export type McpOAuthStarted = v.InferOutput<typeof McpOAuthStartedSchema>;

// GET /api/v1/mcp-oauth/redirect-uri: the address the owner registers in the provider's app.
export const McpOAuthRedirectUriSchema = v.object({ redirectUri: v.string() });
export type McpOAuthRedirectUri = v.InferOutput<typeof McpOAuthRedirectUriSchema>;

/*
 * POST /api/v1/mcp-oauth/discover: the preview of a Connect for an MCP server's address, before the
 * server is saved. It runs the discovery start runs (RFC 9728, 8414, OIDC) with nothing typed and
 * stores nothing. Signed in. Answers 200 with `found: true` and what the server publishes (the
 * authorize and token addresses, whether it offers dynamic client registration, the scopes it lists,
 * empty when it lists none), or `found: false` when it answers and publishes no OAuth metadata (the
 * owner types the addresses). A server that cannot be asked (network failure, timeout, 5xx, metadata
 * that does not parse) is a 502 and metadata naming a non-https address a 400, each { error }: never
 * found: false, because nothing is known then.
 */
export const McpOAuthDiscoverSchema = v.strictObject({ url: McpServerUrlSchema }, objectMessage);
export type McpOAuthDiscover = v.InferOutput<typeof McpOAuthDiscoverSchema>;

export const McpOAuthDiscoveredSchema = v.variant('found', [
  v.object({
    found: v.literal(true),
    authorizeUrl: v.string(),
    tokenUrl: v.string(),
    registrationSupported: v.boolean(),
    scopesSupported: v.array(v.string()),
  }),
  v.object({ found: v.literal(false) }),
]);
export type McpOAuthDiscovered = v.InferOutput<typeof McpOAuthDiscoveredSchema>;

/*
 * DELETE /api/v1/mcp-servers/:id/oauth/client-secret: no body -> McpServerView. Forgets the client
 * secret the server's OAuth sign-in holds (oauthClientSecretHeld becomes false) and keeps the client
 * ID and tokens; the row is pushed and the last Test cleared. The same view, nothing pushed, when
 * there is nothing to forget (no sign-in, or no secret). Another user's or a missing server is 404; a sign-in the hub
 * cannot open with its key is a 409 whose message says to Connect again.
 */

// GET /api/v1/mcp-servers/:id/oauth: pendingUntil is when the latest unfinished Connect expires.
export const McpOAuthStatusSchema = v.object({
  connected: v.boolean(),
  pendingUntil: v.nullable(v.string()),
});
export type McpOAuthStatus = v.InferOutput<typeof McpOAuthStatusSchema>;

/*
 * GET /api/v1/mcp-oauth/callback?code&state: where the provider sends the browser back. Public (the
 * browser carries no session on this cross-site hop); it finds the owner and server only from the
 * state it stored. It answers 302 to /settings/mcp?oauth=connected&server=<id>, or
 * /settings/mcp?oauth=failed&reason=<code>[&server=<id>] with one of these codes, each worded below.
 */
export const mcpOAuthFailureMessages: Record<McpOAuthFailureCode, string> = {
  provider_denied: 'The sign-in was refused or cancelled on the provider’s page.',
  state_invalid:
    'This sign-in link is unknown, already used or expired (it lasts 10 minutes). Click Connect again.',
  server_changed:
    'The server was removed or its address changed while you signed in. Connect again.',
  token_refused:
    'The provider refused to exchange the code for tokens. Check the client ID and secret, and Connect again.',
  no_refresh_token:
    'The provider sent no refresh token, so the sign-in would end within hours. Add the offline-access setting its docs name (for Google access_type=offline and prompt=consent; for others the offline_access scope) and Connect again.',
  not_saved: 'The tokens could not be saved. Connect again.',
};

export const MCP_SSH_PATH_MAX = 256;

/*
 * Where an MCP service listens on one of the owner's SSH servers: the server (its id), the port on
 * that server's loopback and the path of the MCP endpoint, "/mcp" for Unreal Engine's. The path
 * starts with "/", holds no space, control character, "?" or "#", and is at most 256 characters.
 */
export const McpSshSchema = v.strictObject(
  {
    serverId: v.pipe(
      v.number('Must be a number'),
      v.integer('Must be a whole number'),
      v.minValue(1),
    ),
    port: v.pipe(
      v.number('Must be a number'),
      v.integer('Must be a whole number'),
      v.minValue(1, 'Must be 1 to 65535'),
      v.maxValue(65_535, 'Must be 1 to 65535'),
    ),
    path: v.pipe(
      v.string('Must be text'),
      v.trim(),
      v.maxLength(MCP_SSH_PATH_MAX, `Must be at most ${MCP_SSH_PATH_MAX} characters`),
      v.regex(
        /^\/[^\s\x00-\x1F\x7F?#]*$/,
        'Must start with "/" and hold no spaces, "?" or "#", such as /mcp',
      ),
    ),
  },
  objectMessage,
);
export type McpSsh = v.InferOutput<typeof McpSshSchema>;

// The address the hub sends requests to for a server that runs on an SSH server (the migration 150
// check insists on exactly this).
export const mcpSshUrl = (ssh: Pick<McpSsh, 'port' | 'path'>): string =>
  `http://127.0.0.1:${ssh.port}${ssh.path}`;

const mcpDatabaseKinds = ['postgres', 'mysql', 'redis'] as const;
export type McpDatabaseKind = (typeof mcpDatabaseKinds)[number];

const MCP_DATABASE_HOST_PATTERN = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const MCP_DATABASE_TEXT_MAX = 128;
const MCP_DATABASE_PASSWORD_MAX = 1024;
const MCP_DATABASE_CA_MAX = 20_000;

const DatabaseLineSchema = v.pipe(
  v.string('Must be text'),
  v.trim(),
  v.minLength(1, 'Must not be empty'),
  v.maxLength(MCP_DATABASE_TEXT_MAX, `Must be at most ${MCP_DATABASE_TEXT_MAX} characters`),
  v.regex(/^[^\x00-\x1F\x7F]+$/, 'Must be one line'),
);

const DatabasePasswordSchema = v.pipe(
  v.string('Must be text'),
  v.minLength(1, 'Must not be empty'),
  v.maxLength(MCP_DATABASE_PASSWORD_MAX, `Must be at most ${MCP_DATABASE_PASSWORD_MAX} characters`),
  v.regex(/^[^\x00-\x1F\x7F]+$/, 'Must be one line'),
);

const DatabaseCaSchema = v.pipe(
  v.string('Must be text'),
  v.trim(),
  v.maxLength(MCP_DATABASE_CA_MAX, `Must be at most ${MCP_DATABASE_CA_MAX} characters`),
  v.regex(
    /^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n -]+-----END CERTIFICATE-----$/,
    'Must be a certificate in PEM form, from -----BEGIN CERTIFICATE----- to -----END CERTIFICATE-----',
  ),
);

const databaseFields = {
  kind: v.picklist(mcpDatabaseKinds, 'Must be postgres, mysql or redis'),
  host: v.pipe(
    v.string('Must be text'),
    v.trim(),
    v.regex(MCP_DATABASE_HOST_PATTERN, 'Must be a host name or IPv4 address, such as db.internal'),
  ),
  port: v.pipe(
    v.number('Must be a number'),
    v.integer('Must be a whole number'),
    v.minValue(1, 'Must be 1 to 65535'),
    v.maxValue(65_535, 'Must be 1 to 65535'),
  ),
  name: v.nullable(DatabaseLineSchema),
  username: v.nullable(DatabaseLineSchema),
  tls: v.boolean('Must be true or false'),
  caPem: v.nullable(DatabaseCaSchema),
  bastionServerId: v.nullable(
    v.pipe(v.number('Must be a number'), v.integer('Must be a whole number'), v.minValue(1)),
  ),
};

const REDIS_NAME_MESSAGE = 'A Redis database is its number, such as 0';
const redisNameIsNumber = (database: { kind: McpDatabaseKind; name: string | null }): boolean =>
  database.kind !== 'redis' || database.name === null || /^\d{1,3}$/.test(database.name);

const USERNAME_MESSAGE = 'A Postgres or MySQL login needs a username';
const usernameGiven = (database: { kind: McpDatabaseKind; username: string | null }): boolean =>
  database.kind === 'redis' || database.username !== null;

const McpDatabaseCreateSchema = v.pipe(
  v.strictObject(
    {
      ...databaseFields,
      name: v.optional(databaseFields.name, null),
      username: v.optional(databaseFields.username, null),
      caPem: v.optional(databaseFields.caPem, null),
      bastionServerId: v.optional(databaseFields.bastionServerId, null),
      password: v.optional(DatabasePasswordSchema),
    },
    objectMessage,
  ),
  v.forward(
    v.check((database) => redisNameIsNumber(database), REDIS_NAME_MESSAGE),
    ['name'],
  ),
  v.forward(
    v.check((database) => usernameGiven(database), USERNAME_MESSAGE),
    ['username'],
  ),
);
export type McpDatabaseCreate = v.InferOutput<typeof McpDatabaseCreateSchema>;

const McpDatabasePatchSchema = v.pipe(
  v.strictObject(
    {
      ...databaseFields,
      name: v.optional(databaseFields.name, null),
      username: v.optional(databaseFields.username, null),
      caPem: v.optional(databaseFields.caPem, null),
      bastionServerId: v.optional(databaseFields.bastionServerId, null),
      password: v.optional(v.nullable(DatabasePasswordSchema)),
    },
    objectMessage,
  ),
  v.forward(
    v.check((database) => redisNameIsNumber(database), REDIS_NAME_MESSAGE),
    ['name'],
  ),
  v.forward(
    v.check((database) => usernameGiven(database), USERNAME_MESSAGE),
    ['username'],
  ),
);

const McpDatabaseViewSchema = v.object({
  ...databaseFields,
  hasPassword: v.boolean(),
});
export type McpDatabaseView = v.InferOutput<typeof McpDatabaseViewSchema>;

export const mcpDatabaseUrl = (
  database: Pick<McpDatabaseCreate, 'kind' | 'host' | 'port'>,
): string => `${database.kind}://${database.host}:${database.port}`;

const DATABASE_FIELDS_MESSAGE =
  'A database takes none of url, ssh, apiKey and oauth: its login is database.username and database.password';
const ADDRESS_MESSAGE =
  'Give url (a hosted server), ssh (a server that runs on your SSH server) or database (a Postgres, MySQL or Redis), only one';

const SSH_NO_SIGN_IN_MESSAGE =
  'A server that runs on an SSH server takes no apiKey or oauth: the service on its loopback has no sign-in';

const BOTH_AUTH_MESSAGE =
  'apiKey and oauth cannot both be set: a server signs in with one, so send null for the other';

// POST /api/v1/mcp-servers. Exactly one of url and ssh. apiKey and oauth left out: the server needs no sign-in.
export const McpServerCreateSchema = v.pipe(
  v.strictObject(
    {
      name: McpServerNameSchema,
      url: v.optional(McpServerUrlSchema),
      ssh: v.optional(McpSshSchema),
      database: v.optional(McpDatabaseCreateSchema),
      apiKey: v.optional(McpApiKeySchema),
      oauth: v.optional(McpOAuthSchema),
      oauthSettings: v.optional(McpOAuthSettingsSchema),
    },
    objectMessage,
  ),
  v.forward(
    v.check((body) => body.apiKey === undefined || body.oauth === undefined, BOTH_AUTH_MESSAGE),
    ['oauth'],
  ),
  v.forward(
    v.check(
      (body) =>
        [body.url, body.ssh, body.database].filter((address) => address !== undefined).length === 1,
      ADDRESS_MESSAGE,
    ),
    ['database'],
  ),
  v.forward(
    v.check(
      (body) => body.ssh === undefined || (body.apiKey === undefined && body.oauth === undefined),
      SSH_NO_SIGN_IN_MESSAGE,
    ),
    ['apiKey'],
  ),
  v.forward(
    v.check(
      (body) =>
        body.database === undefined ||
        (body.apiKey === undefined && body.oauth === undefined && body.oauthSettings === undefined),
      DATABASE_FIELDS_MESSAGE,
    ),
    ['database'],
  ),
);
export type McpServerCreate = v.InferOutput<typeof McpServerCreateSchema>;

// PATCH /api/v1/mcp-servers/:id: a field left out keeps what is stored; ssh replaces the whole place it
// runs and url makes it a hosted server again (never both); apiKey a string replaces the
// key and null removes it; oauth an object replaces the OAuth sign-in and null removes it. A
// non-null apiKey with a non-null oauth is refused.
export const McpServerPatchSchema = v.pipe(
  v.strictObject(
    {
      name: v.optional(McpServerNameSchema),
      url: v.optional(McpServerUrlSchema),
      ssh: v.optional(McpSshSchema),
      database: v.optional(McpDatabasePatchSchema),
      apiKey: v.optional(v.nullable(McpApiKeySchema)),
      oauth: v.optional(v.nullable(McpOAuthSchema)),
      oauthSettings: v.optional(v.nullable(McpOAuthSettingsSchema)),
    },
    objectMessage,
  ),
  v.forward(
    v.check(
      (patch) => (patch.apiKey ?? null) === null || (patch.oauth ?? null) === null,
      BOTH_AUTH_MESSAGE,
    ),
    ['oauth'],
  ),
  v.forward(
    v.check(
      (patch) =>
        [patch.url, patch.ssh, patch.database].filter((address) => address !== undefined).length <=
        1,
      ADDRESS_MESSAGE,
    ),
    ['database'],
  ),
  v.forward(
    v.check(
      (patch) =>
        patch.ssh === undefined ||
        ((patch.apiKey ?? null) === null && (patch.oauth ?? null) === null),
      SSH_NO_SIGN_IN_MESSAGE,
    ),
    ['apiKey'],
  ),
  v.check(
    (patch) => Object.values(patch).some((field) => field !== undefined),
    'Give at least one of name, url, ssh, database, apiKey, oauth and oauthSettings',
  ),
);
export type McpServerPatch = v.InferOutput<typeof McpServerPatchSchema>;

export const McpToolSummarySchema = v.object({ name: v.string(), description: v.string() });

/*
 * A Test's answer, and what the server stores as testResult: ok true with the tools the server
 * listed (name and description), or ok false with why in `error` (one line, never the key) and no
 * tools.
 */
export const McpTestResultSchema = v.object({
  ok: v.boolean(),
  tools: v.array(McpToolSummarySchema),
  error: v.optional(v.string()),
  schemaTokens: v.optional(v.number()),
});
export type McpTestResult = v.InferOutput<typeof McpTestResultSchema>;

export const mcpAuthModes = ['none', 'key', 'oauth'] as const;
export type McpAuthMode = (typeof mcpAuthModes)[number];

/*
 * A server as every answer shows it. hasKey says an API key is stored, never the key or any part of
 * it. auth is how it signs in: 'none', 'key' (hasKey) or 'oauth'; oauthClientId is the OAuth client
 * ID (not secret), null unless auth is 'oauth'. The next three are read from the stored sign-in
 * itself, so they are true whatever the last Connect said, and false/null when auth is not 'oauth'
 * or the sign-in cannot be opened with the hub's key (the Test names that): oauthClientSecretHeld says
 * a client secret is stored (it can be removed with DELETE /api/v1/mcp-servers/:id/oauth/client-secret);
 * oauthExpiresAt is the ISO time the cached access token expires, null when none is cached yet (a
 * pasted sign-in before its first use) or it never expires; oauthRenewable says a refresh token is
 * held, so an expired access token is renewed on use (a client shows Expired when the expiry has
 * passed and this is false). They change on a renewal without a push; the Test and the next read
 * show them. oauthSettings are what the owner typed for the
 * Connect (not secret), null until saved; oauthConnectResult is how the last Connect that came back
 * ended, null before the first and again whenever the OAuth sign-in it was about is removed or
 * replaced (PATCH oauth or apiKey), so a "connected" result never outlives its sign-in. The client secret,
 * refresh token and access token are never shown. testedAt (ISO text) and testResult are the last Test, null until one ran and again after the
 * url or key changes. agentIds are the agents it is attached to, ascending.
 */
export const McpServerViewSchema = v.object({
  id: v.number(),
  name: v.string(),
  url: v.string(),
  // where it runs on one of the owner's SSH servers; null for a hosted server
  ssh: v.nullable(McpSshSchema),
  database: v.nullable(McpDatabaseViewSchema),
  hasKey: v.boolean(),
  auth: v.picklist(mcpAuthModes),
  oauthClientId: v.nullable(v.string()),
  oauthClientSecretHeld: v.boolean(),
  oauthExpiresAt: v.nullable(v.string()),
  oauthRenewable: v.boolean(),
  oauthSettings: v.nullable(McpOAuthSettingsSchema),
  oauthConnectResult: v.nullable(McpConnectResultSchema),
  testedAt: v.nullable(v.string()),
  testResult: v.nullable(McpTestResultSchema),
  agentIds: v.array(v.number()),
});
export type McpServerView = v.InferOutput<typeof McpServerViewSchema>;

// Just enough of a server to pick it by: what read_agent shows for an agent's attached servers.
export const McpServerSummarySchema = v.pick(McpServerViewSchema, ['id', 'name']);
export type McpServerSummary = v.InferOutput<typeof McpServerSummarySchema>;
