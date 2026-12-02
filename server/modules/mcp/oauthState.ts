import * as v from 'valibot';

/*
 * What an OAuth-signed-in MCP server's one sealed secret holds (migration 146, bearerToken.ts):
 * the client secret and the refresh token the owner pasted or a Connect (oauthConnect.ts) got, and
 * the access token the hub last got with its expiry (epoch milliseconds), both null until the first
 * renewal of a pasted sign-in. They are one value so a renewal saves the server's rotated refresh
 * token and the new access token in a single write. Opened only on the server side; no part of it
 * reaches an answer, a log line or the sandbox.
 *
 * clientSecret is null for a public client (a client registered with the server, RFC 7591). A null
 * refreshToken with an access token and no expiry is a token that never expires (Slack user tokens
 * without rotation): bearerToken.ts uses it as it is and never renews.
 */
const OAuthStateSchema = v.strictObject({
  clientSecret: v.nullable(v.string()),
  refreshToken: v.nullable(v.string()),
  accessToken: v.nullable(v.string()),
  accessExpiresAt: v.nullable(v.number()),
});
export type OAuthState = v.InferOutput<typeof OAuthStateSchema>;

export const sealableState = (state: OAuthState): string => JSON.stringify(state);

// The state in `text`, or null when it is not one (a value written by other code, or damaged).
export const readState = (text: string): OAuthState | null => {
  try {
    const parsed = v.safeParse(OAuthStateSchema, JSON.parse(text));
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
};
