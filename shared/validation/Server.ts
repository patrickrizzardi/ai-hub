import * as v from 'valibot';
import { objectMessage } from './Secret';

/*
 * Server access (server/modules/hostAccess, migration 104): the SSH servers each user adds, the
 * private key that logs in to one, and the user's SSH switch. Everything here is the signed-in
 * user's own; another user's server answers 404 as one that does not exist.
 *
 * GET    /api/v1/servers                    ServerView[]
 * POST   /api/v1/servers                    ServerCreate -> 201 ServerView
 * GET    /api/v1/servers/:id                ServerView
 * PATCH  /api/v1/servers/:id                ServerPatch -> ServerView. A new host, port or SSH user
 *        clears the host key (pin, confirmation and change time) and the login uid (they were found
 *        for the old address), and ends the server's open connections; so does a new key
 * POST   /api/v1/servers/:id/host-key/fetch   no body -> HostKeyFetchView: the host key the server
 *        presents, through the address policy; pins nothing and leaves the server unchanged. 400
 *        blockedAddress; 409 notConfigured; 502 unreachable or refused; 504 timeout
 * POST   /api/v1/servers/:id/host-key/confirm HostKeyConfirm -> ServerHostKeyConfirmView: the
 *        ServerView, now pinned and confirmed, and `connection`, the one login that follows
 *        ("Confirm and connect"). The key is fetched again and pinned only when its fingerprint
 *        equals the one sent, else 409 hostKeyMismatch and nothing changes. Clears hostKeyChangedAt
 * DELETE /api/v1/servers/:id                204, the server and its key gone
 * PUT    /api/v1/servers/:id/key            ServerKeyInput -> ServerKeySetView. The one call that
 *        sets or replaces the private key; Settings › Toolchains › SSH and the Credentials page both
 *        send it. 400 keyUnreadable, keyEncrypted or keyTypeUnsupported. The key is saved first and
 *        stays saved whatever follows. With the host key confirmed it then logs in once
 *        (`connection`); with none confirmed it fetches the host key (`hostKeyOffer`) for the
 *        person to confirm
 * DELETE /api/v1/servers/:id/key            ServerView with no key
 * GET    /api/v1/server-settings            SshSettingsView
 * PATCH  /api/v1/server-settings            SshSettingsPatch -> SshSettingsView; turning SSH off
 *        withdraws the user's waiting SSH access requests (SshAccess.ts), their ids in
 *        withdrawnRequestIds
 *
 * Every write answers the full row. The private key is write-only: no answer, list, push or log
 * line carries it; the one thing shown of it is its public SHA256 fingerprint (`keyFingerprint`,
 * the form `ssh-keygen -l` prints). Its sealed secret is of kind `server`, which the secrets API
 * never lists.
 *
 * A server is usable (ServerTarget, modules/hostAccess/servers.ts targetOf) only with a key and
 * only while the user's SSH switch is on (riskAcknowledgedAt, the at-your-own-risk box, is advice
 * the UI shows and gates nothing); a connection also needs
 * a confirmed host key (hostKeyConfirmedAt set). A server that is added or changed reaches the
 * owner's clients as a rowUpdated message of kind server carrying the ServerView (RowUpdated.ts);
 * a delete is not pushed.
 */

export const SERVER_NAME_MAX = 100;
export const SERVER_HOST_MAX = 253;
export const SERVER_DEFAULT_PORT = 22;
export const MAX_SERVERS_PER_USER = 100;
// at most 32 characters, never starts with `-` (ssh would read it as an option)
export const SSH_USER_PATTERN = /^[a-z_][a-z0-9_.-]{0,31}$/;
// the largest private key the API takes, in UTF-8 bytes; a 16384-bit RSA key is under 13 KiB
export const SERVER_KEY_MAX_BYTES = 16_384;

const HOSTNAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6_CHARACTERS = /^[0-9a-f:.]+$/;
// the last label of a name that a resolver may read as a number (`127.1`, `0x7f.1`, `2130706433`)
const NUMBER_LIKE_LABEL = /^(?:0x[0-9a-f]*|\d+)$/;

/*
 * Why a host (already trimmed and lowercased) is not a hostname or an IP address, or null when it
 * is one. O(length) time, O(1) memory. A hostname is dot-separated labels of letters, digits and
 * `-` (RFC 1123), no label starting or ending with `-`; a name whose last label looks like a
 * number is refused unless the whole is a plain dotted IPv4 address, since resolvers read
 * `127.1` and `0x7f.1` as addresses. An IPv6 address is the bare literal, with no zone (`%eth0`) and
 * no brackets. The address policy (which addresses the hub may connect to) is a separate check
 * before every connect; this only says what the field can hold.
 */
export const hostProblem = (host: string): string | null => {
  if (host === '') return 'Must not be empty';
  if (host.length > SERVER_HOST_MAX) return `Must be at most ${SERVER_HOST_MAX} characters`;
  if (host.includes(':')) {
    if (!IPV6_CHARACTERS.test(host)) return 'An IPv6 address holds only hex digits, ":" and "."';
    return URL.canParse(`http://[${host}]/`) ? null : 'Not a valid IPv6 address';
  }
  const labels = host.split('.');
  const last = labels.at(-1) ?? '';
  if (/^[\d.]+$/.test(host)) return IPV4.test(host) ? null : 'Not a valid IPv4 address';
  if (NUMBER_LIKE_LABEL.test(last)) {
    return 'Looks like a number but is not a plain IPv4 address (use four numbers from 0 to 255)';
  }
  if (!labels.every((label) => HOSTNAME_LABEL.test(label))) {
    return 'Must be a hostname (letters, digits and "-" in dot-separated labels, none starting or ending with "-") or an IP address';
  }
  return null;
};

const ServerNameSchema = v.pipe(
  v.string('Must be text'),
  v.trim(),
  v.minLength(1, 'Must not be empty'),
  v.maxLength(SERVER_NAME_MAX, `Must be at most ${SERVER_NAME_MAX} characters`),
  // oxlint-disable-next-line no-control-regex -- refusing control characters is the point
  v.regex(/^[^\u0000-\u001f\u007f]*$/, 'Must not contain control characters'),
);

export const ServerHostSchema = v.pipe(
  v.string('Must be text'),
  v.trim(),
  v.toLowerCase(),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const problem = hostProblem(dataset.value);
    if (problem !== null) addIssue({ message: problem });
  }),
);

export const ServerPortSchema = v.pipe(
  v.number('Must be a number'),
  v.integer('Must be a whole number'),
  v.minValue(1, 'Must be from 1 to 65535'),
  v.maxValue(65_535, 'Must be from 1 to 65535'),
);

export const SshUserSchema = v.pipe(
  v.string('Must be text'),
  v.regex(
    SSH_USER_PATTERN,
    'Must start with a lowercase letter or "_", then lowercase letters, digits, "_", "." and "-", at most 32 characters',
  ),
);

/*
 * The private key as sent: text, not empty, at most SERVER_KEY_MAX_BYTES. Every message is fixed
 * text: valibot's own would quote the input, and the input here is the secret. What the text must
 * be (an unencrypted OpenSSH, PKCS#8, PKCS#1 or SEC1 private key of a type ssh takes) is judged by
 * the server (modules/hostAccess/keyFingerprint.ts), which names the failure with a code.
 */
export const ServerPrivateKeySchema = v.pipe(
  v.string('Must be text'),
  v.check((value) => value.trim() !== '', 'Must not be empty'),
  v.maxBytes(SERVER_KEY_MAX_BYTES, `Must be at most ${SERVER_KEY_MAX_BYTES} bytes`),
  v.check((value) => !value.includes('\0'), 'Must not contain a NUL character'),
);

// POST /api/v1/servers. port is 22 and riskAcknowledged false when left out.
export const ServerCreateSchema = v.strictObject(
  {
    name: ServerNameSchema,
    host: ServerHostSchema,
    port: v.optional(ServerPortSchema, SERVER_DEFAULT_PORT),
    sshUser: SshUserSchema,
    riskAcknowledged: v.optional(v.boolean('Must be true or false'), false),
  },
  objectMessage,
);
export type ServerCreate = v.InferOutput<typeof ServerCreateSchema>;

// PATCH /api/v1/servers/:id: every field left out keeps what is stored. riskAcknowledged true
// stamps the time (kept when already set), false clears it.
export const ServerPatchSchema = v.pipe(
  v.strictObject(
    {
      name: v.optional(ServerNameSchema),
      host: v.optional(ServerHostSchema),
      port: v.optional(ServerPortSchema),
      sshUser: v.optional(SshUserSchema),
      riskAcknowledged: v.optional(v.boolean('Must be true or false')),
    },
    objectMessage,
  ),
  v.check(
    (patch) => Object.values(patch).some((field) => field !== undefined),
    'Give at least one of name, host, port, sshUser and riskAcknowledged',
  ),
);
export type ServerPatch = v.InferOutput<typeof ServerPatchSchema>;

// PUT /api/v1/servers/:id/key
export const ServerKeyInputSchema = v.strictObject(
  { privateKey: ServerPrivateKeySchema },
  objectMessage,
);
export type ServerKeyInput = v.InferOutput<typeof ServerKeyInputSchema>;

// POST /api/v1/servers/:id/host-key/confirm: the fingerprint the person saw, as host-key/fetch gave it.
export const HostKeyConfirmSchema = v.strictObject(
  {
    fingerprint: v.pipe(
      v.string('Must be text'),
      v.regex(
        /^SHA256:[A-Za-z0-9+/]{43}$/,
        'Must be a SHA256 fingerprint, as host-key/fetch shows it',
      ),
    ),
  },
  objectMessage,
);
export type HostKeyConfirm = v.InferOutput<typeof HostKeyConfirmSchema>;

// What host-key/fetch answers: the key the server presented (its type as ssh names it) and its
// fingerprint, `SHA256:` and 43 base64 characters, the form `ssh-keygen -l` prints.
export const HostKeyFetchViewSchema = v.object({
  fingerprint: v.string(),
  keyType: v.string(),
});
export type HostKeyFetchView = v.InferOutput<typeof HostKeyFetchViewSchema>;

/*
 * The one login that "Set key" and "Confirm and connect" make: through the hub's connector, under
 * the address policy and the pinned host key, as the ssh tool does, running `id -u`. ok true: the
 * login worked as `uid`; `root` is uid === 0 and is advice only (a root login is best avoided), it
 * never blocks. ok false names why in `kind`, with a `message` written to be shown. A failed login
 * never undoes the saved key or the pinned host key.
 *   refused        the server answered and said no (the key is not accepted, or the login ran no
 *                  command); `message` has its words
 *   unreachable    nothing answered, or the host could not be resolved
 *   hostKeyChanged the server presents a different host key from the pinned one; the confirmation is
 *                  withdrawn (hostKeyConfirmedAt null) until the person confirms again
 *   blockedAddress the address policy refuses the server's address
 *   timeout        the server did not answer in time
 *   notConfigured  the server cannot be logged in to as set up (SSH is switched off, the stored key
 *                  cannot be opened, there is no key, the server was edited meanwhile)
 */
export const serverConnectionFailureKinds = [
  'refused',
  'unreachable',
  'hostKeyChanged',
  'blockedAddress',
  'timeout',
  'notConfigured',
] as const;
export type ServerConnectionFailureKind = (typeof serverConnectionFailureKinds)[number];

export const ServerConnectionSchema = v.variant('ok', [
  v.object({ ok: v.literal(true), uid: v.number(), root: v.boolean() }),
  v.object({
    ok: v.literal(false),
    kind: v.picklist(serverConnectionFailureKinds),
    message: v.string(),
  }),
]);
export type ServerConnection = v.InferOutput<typeof ServerConnectionSchema>;

// PATCH /api/v1/server-settings
export const SshSettingsPatchSchema = v.strictObject(
  { sshEnabled: v.boolean('Must be true or false') },
  objectMessage,
);
export type SshSettingsPatch = v.InferOutput<typeof SshSettingsPatchSchema>;

/*
 * A server as every answer shows it. Dates are ISO strings. hasKey says a private key is stored;
 * keyFingerprint is its public SHA256 fingerprint (`SHA256:` and 43 base64 characters), null with
 * no key. hostKey is the pinned host key line, null until confirmed; the hub connects only while
 * hostKeyConfirmedAt is set. hostKeyChangedAt is set when a connection found a different key from the
 * pinned one: the old pin stays in hostKey, hostKeyConfirmedAt is null, and nothing connects until
 * a confirm clears hostKeyChangedAt. loginUid is the uid the login lands as and loginUidCheckedAt when
 * it was read: both null until a login has worked (PUT key, host-key/confirm).
 */
export const ServerViewSchema = v.object({
  id: v.number(),
  name: v.string(),
  host: v.string(),
  port: v.number(),
  sshUser: v.string(),
  hasKey: v.boolean(),
  keyFingerprint: v.nullable(v.string()),
  hostKey: v.nullable(v.string()),
  hostKeyConfirmedAt: v.nullable(v.string()),
  hostKeyChangedAt: v.nullable(v.string()),
  riskAcknowledgedAt: v.nullable(v.string()),
  loginUid: v.nullable(v.number()),
  loginUidCheckedAt: v.nullable(v.string()),
  createdAt: v.string(),
  updatedAt: v.string(),
});
export type ServerView = v.InferOutput<typeof ServerViewSchema>;

/*
 * PUT /servers/:id/key answers the ServerView (the key now set) and one of:
 *  - `connection`, when the host key was confirmed: the login that followed, or why it failed;
 *  - `hostKeyOffer`, when it was not: the host key the server presents now, for the person to
 *    confirm (POST host-key/confirm with its fingerprint). If it could not be fetched, `connection`
 *    is the failure (blockedAddress, unreachable, refused, timeout, notConfigured) instead.
 * The other is null.
 */
export const ServerKeySetViewSchema = v.object({
  ...ServerViewSchema.entries,
  connection: v.nullable(ServerConnectionSchema),
  hostKeyOffer: v.nullable(HostKeyFetchViewSchema),
});
export type ServerKeySetView = v.InferOutput<typeof ServerKeySetViewSchema>;

// POST /servers/:id/host-key/confirm: the ServerView after the pin, and the login that followed.
export const ServerHostKeyConfirmViewSchema = v.object({
  ...ServerViewSchema.entries,
  connection: ServerConnectionSchema,
});
export type ServerHostKeyConfirmView = v.InferOutput<typeof ServerHostKeyConfirmViewSchema>;

export const SshSettingsViewSchema = v.object({
  sshEnabled: v.boolean(),
  updatedAt: v.nullable(v.string()),
  // the agents' SSH access requests this PATCH withdrew because it switched SSH off (status
  // withdrawn; the Undo of the toast restores each with POST /api/v1/library-changes/:id/restore);
  // empty otherwise
  withdrawnRequestIds: v.array(v.number()),
});
export type SshSettingsView = v.InferOutput<typeof SshSettingsViewSchema>;

/*
 * The stable name of a refusal from the servers routes (ErrorResponse `code`):
 *   serverNotFound       no such server of the caller's (another user's looks the same)
 *   nameTaken            the caller already has a server of that name
 *   keyUnreadable        the text is not a private key the hub can read
 *   keyEncrypted         the key is protected by a passphrase; ssh cannot use it unattended
 *   keyTypeUnsupported   a key type ssh does not take here (only ed25519, RSA and ECDSA P-256,
 *                        P-384 and P-521)
 *   noKey                the server has no key yet (targetOf)
 *   sshDisabled          the user's SSH switch is off (targetOf)
 *   tooManyServers       the caller already has MAX_SERVERS_PER_USER servers
 *   keyUnopenable        the stored key was sealed with a key this hub does not hold, or is
 *                        damaged (targetOf); set it again
 *   blockedAddress       the address policy refuses the server's address (host-key/fetch; 400)
 *   notConfigured        the server cannot be used as it is set up (host-key/fetch; 409)
 *   unreachable          nothing answered, or nothing offered a host key (host-key/fetch; 502)
 *   refused              the server answered and said no (host-key/fetch; 502)
 *   timeout              the server did not answer in time (host-key/fetch; 504)
 *   usedByMcpServer      DELETE of a server that an MCP server runs on (McpServer.ts `ssh`; 409); the
 *                        message names them
 *   hostKeyMismatch      the server now presents a different key from the fingerprint sent
 *                        (host-key/confirm; 409); fetch it again
 */
export const serversErrorCodes = [
  'serverNotFound',
  'nameTaken',
  'keyUnreadable',
  'keyEncrypted',
  'keyTypeUnsupported',
  'noKey',
  'sshDisabled',
  'tooManyServers',
  'keyUnopenable',
  'blockedAddress',
  'notConfigured',
  'unreachable',
  'refused',
  'timeout',
  'usedByMcpServer',
  'hostKeyMismatch',
] as const;
export type ServersErrorCode = (typeof serversErrorCodes)[number];

/*
 * What a connector needs to reach one server, for the hub's own server side only: never an answer.
 * `address` is the host as stored; the address policy vets it before every connect. `hostKeyAlias`
 * names the server in a known-hosts file independent of its address. hostKey is null until the
 * user confirms it.
 */
export interface ServerTarget {
  userId: number;
  serverId: number;
  address: string;
  hostKeyAlias: string;
  port: number;
  sshUser: string;
  hostKey: string | null;
  adapter: 'direct';
}
