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
 * PATCH  /api/v1/mcp-servers/:id         McpServerPatch -> McpServerView. A new url or key clears the
 *        last Test (it was about the old address or key)
 * DELETE /api/v1/mcp-servers/:id         204: the server, its key and its agent attachments gone
 * POST   /api/v1/mcp-servers/:id/test    no body -> McpTestResult. Connects with the stored key,
 *        lists the tools, stores testedAt and testResult on the server and pushes its row. A server
 *        that cannot be reached or refuses the key is a 200 with ok false and `error`, not an HTTP
 *        error
 *
 * Attaching to agents: an agent's REST update (PUT /api/v1/agents/:id) takes `mcpServerIds`, the
 * whole list (replacing; left out, the agent keeps its servers), and an agent's view returns it (Agent.ts). A
 * library change request for an agent carries it too (write_agent's mcpServerIds).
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

// OAuth refresh: the client id and secret and the refresh token the hub renews its access token
// from. All three are required together; the secret and token are write-only like the API key.
export const McpOauthSchema = v.strictObject(
  {
    clientId: v.pipe(v.string('Must be text'), v.trim(), v.minLength(1, 'Must not be empty')),
    clientSecret: v.pipe(v.string('Must be text'), v.trim(), v.minLength(1, 'Must not be empty')),
    refreshToken: v.pipe(v.string('Must be text'), v.trim(), v.minLength(1, 'Must not be empty')),
  },
  objectMessage,
);
export type McpOauth = v.InferOutput<typeof McpOauthSchema>;

// POST /api/v1/mcp-servers. apiKey left out: the server needs no key. oauth and an apiKey together
// are refused.
export const McpServerCreateSchema = v.strictObject(
  {
    name: McpServerNameSchema,
    url: McpServerUrlSchema,
    apiKey: v.optional(McpApiKeySchema),
    oauth: v.optional(McpOauthSchema),
  },
  objectMessage,
);
export type McpServerCreate = v.InferOutput<typeof McpServerCreateSchema>;

// PATCH /api/v1/mcp-servers/:id: a field left out keeps what is stored; apiKey a string replaces the
// key and null removes it; oauth an object replaces the OAuth settings and null clears them. Setting
// one of apiKey and oauth clears the other.
export const McpServerPatchSchema = v.pipe(
  v.strictObject(
    {
      name: v.optional(McpServerNameSchema),
      url: v.optional(McpServerUrlSchema),
      apiKey: v.optional(v.nullable(McpApiKeySchema)),
      oauth: v.optional(v.nullable(McpOauthSchema)),
    },
    objectMessage,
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

/*
 * A server as every answer shows it. hasKey says an API key is stored, never the key or any part of
 * it. testedAt (ISO text) and testResult are the last Test, null until one ran and again after the
 * url or key changes. agentIds are the agents it is attached to, ascending.
 */
export const McpServerViewSchema = v.object({
  id: v.number(),
  name: v.string(),
  url: v.string(),
  hasKey: v.boolean(),
  // how the hub signs in to the server; oauthClientId is the client id when auth is 'oauth'. The
  // client secret, refresh token and access token are never returned.
  auth: v.picklist(['none', 'key', 'oauth']),
  oauthClientId: v.nullable(v.string()),
  testedAt: v.nullable(v.string()),
  testResult: v.nullable(McpTestResultSchema),
  agentIds: v.array(v.number()),
});
export type McpServerView = v.InferOutput<typeof McpServerViewSchema>;

// Just enough of a server to pick it by: what read_agent shows for an agent's attached servers.
export const McpServerSummarySchema = v.pick(McpServerViewSchema, ['id', 'name']);
export type McpServerSummary = v.InferOutput<typeof McpServerSummarySchema>;
