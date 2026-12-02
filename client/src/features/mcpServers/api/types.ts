import type { McpServerView } from '@shared/validation/McpServer';

/*
 * What the Connect screens read beyond shared/validation/McpServer.ts today. The server work for
 * card #1566 adds three fields to McpServerView (the client secret flag, the access token's expiry
 * and whether it renews) and a discovery route; until that branch is synced, they are typed here.
 * They are optional so the rows the socket pushes (typed by RowUpdated.ts) fit. Once McpServerView
 * carries them, `McpServerRow` becomes `McpServerView` and this block goes.
 */
export type McpServerRow = McpServerView & {
  /** Whether the hub holds a client secret for the sign-in (never the secret). */
  readonly oauthClientSecretHeld?: boolean;
  /** When the current access token stops working (ISO text); null when it never does or none. */
  readonly oauthExpiresAt?: string | null;
  /** Whether the hub can renew the access token by itself. */
  readonly oauthRenewable?: boolean;
};

/** POST /mcp-oauth/discover: what the hub found of a server's sign-in, from its address alone. */
export type OauthDiscovery =
  | {
      readonly found: true;
      readonly authorizeUrl: string;
      readonly tokenUrl: string;
      readonly registrationSupported: boolean;
      readonly scopesSupported: ReadonlyArray<string>;
    }
  | { readonly found: false };
