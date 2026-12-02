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
 * 400 that names both. There is no browser sign-in: the owner runs the OAuth flow elsewhere.
 *
 * The API key is write-only and Bearer only. It is sealed in the secrets store as a secret of kind
 * `mcp` (Secret.ts), created, replaced and deleted only through these routes (the generic secret
 * routes refuse it), and opened only on the hub's server side, for a Test and for a turn's
 * connection. No answer, list, push, log line or agent-side environment carries it; the one thing
 * shown of it is `hasKey`. Custom header names are not supported.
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

const BOTH_AUTH_MESSAGE =
  'apiKey and oauth cannot both be set: a server signs in with one, so send null for the other';

// POST /api/v1/mcp-servers. apiKey and oauth left out: the server needs no sign-in.
export const McpServerCreateSchema = v.pipe(
  v.strictObject(
    {
      name: McpServerNameSchema,
      url: McpServerUrlSchema,
      apiKey: v.optional(McpApiKeySchema),
      oauth: v.optional(McpOAuthSchema),
    },
    objectMessage,
  ),
  v.forward(
    v.check((body) => body.apiKey === undefined || body.oauth === undefined, BOTH_AUTH_MESSAGE),
    ['oauth'],
  ),
);
export type McpServerCreate = v.InferOutput<typeof McpServerCreateSchema>;

// PATCH /api/v1/mcp-servers/:id: a field left out keeps what is stored; apiKey a string replaces the
// key and null removes it; oauth an object replaces the OAuth sign-in and null removes it. A
// non-null apiKey with a non-null oauth is refused.
export const McpServerPatchSchema = v.pipe(
  v.strictObject(
    {
      name: v.optional(McpServerNameSchema),
      url: v.optional(McpServerUrlSchema),
      apiKey: v.optional(v.nullable(McpApiKeySchema)),
      oauth: v.optional(v.nullable(McpOAuthSchema)),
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
  v.check(
    (patch) => Object.values(patch).some((field) => field !== undefined),
    'Give at least one of name, url, apiKey and oauth',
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
});
export type McpTestResult = v.InferOutput<typeof McpTestResultSchema>;

export const mcpAuthModes = ['none', 'key', 'oauth'] as const;
export type McpAuthMode = (typeof mcpAuthModes)[number];

/*
 * A server as every answer shows it. hasKey says an API key is stored, never the key or any part of
 * it. auth is how it signs in: 'none', 'key' (hasKey) or 'oauth'; oauthClientId is the OAuth client
 * ID (not secret), null unless auth is 'oauth'. The client secret, refresh token and access token
 * are never shown. testedAt (ISO text) and testResult are the last Test, null until one ran and again after the
 * url or key changes. agentIds are the agents it is attached to, ascending.
 */
export const McpServerViewSchema = v.object({
  id: v.number(),
  name: v.string(),
  url: v.string(),
  hasKey: v.boolean(),
  auth: v.picklist(mcpAuthModes),
  oauthClientId: v.nullable(v.string()),
  testedAt: v.nullable(v.string()),
  testResult: v.nullable(McpTestResultSchema),
  agentIds: v.array(v.number()),
});
export type McpServerView = v.InferOutput<typeof McpServerViewSchema>;

// Just enough of a server to pick it by: what read_agent shows for an agent's attached servers.
export const McpServerSummarySchema = v.pick(McpServerViewSchema, ['id', 'name']);
export type McpServerSummary = v.InferOutput<typeof McpServerSummarySchema>;
