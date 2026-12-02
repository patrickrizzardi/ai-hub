import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { SealedTokenRow } from '@/components/ui/SealedTokenRow';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { Segment } from '@/components/ui/SegmentedControl';
import type { McpOAuth, McpServerView } from '@shared/validation/McpServer';

import { Hint, TokenField } from '../../secrets/components/dialogParts';
import type { AuthChoice } from '../logic/mcpDraft';
import { oauthIdChanged } from '../logic/mcpDraft';
import { TextField } from './McpServerFields';

const authSegments: ReadonlyArray<Segment<AuthChoice>> = [
  { value: 'none', label: 'No key' },
  { value: 'key', label: 'API key' },
  { value: 'oauth', label: 'OAuth refresh token' },
];

/** How the hub signs in to the server: no key, an API key, or an OAuth refresh token. */
export const AuthField = ({
  value,
  onChange,
}: {
  readonly value: AuthChoice;
  readonly onChange: (auth: AuthChoice) => void;
}): ReactElement => (
  <div className="grid gap-[7px]">
    <span aria-hidden="true" className="text-label font-medium text-dim">
      Authentication
    </span>
    <SegmentedControl<AuthChoice>
      aria-label="Authentication"
      framed
      segments={authSegments}
      value={value}
      onValueChange={onChange}
    />
  </div>
);

/**
 * The OAuth refresh settings. The client ID is shown as saved; the client secret and refresh token
 * are write-only, so a saved server shows them as set and sealed, like the API key. Changing any of
 * the three means entering all three, so a changed client ID opens the two secret fields too.
 */
export const OauthFields = ({
  server,
  value,
  onChange,
  replacing,
  onReplacing,
  incomplete,
}: {
  /** The server being edited; null for a new one. */
  readonly server: McpServerView | null;
  readonly value: McpOAuth;
  readonly onChange: (oauth: McpOAuth) => void;
  /** Whether the saved client secret and refresh token are being replaced. */
  readonly replacing: boolean;
  readonly onReplacing: (replacing: boolean) => void;
  /** Whether Save is off because a changed OAuth setting lacks one of the three fields. */
  readonly incomplete: boolean;
}): ReactElement => {
  const stored = server?.auth === 'oauth';
  const secretsOpen = !stored || replacing || oauthIdChanged(server, value.clientId);
  return (
    <div className="grid gap-4">
      <TextField
        label="Client ID"
        value={value.clientId}
        onChange={(clientId) => onChange({ ...value, clientId })}
        error={null}
        placeholder="1234567890.1234567890"
        hint="From the server’s OAuth app. Not secret, so it stays visible once saved."
      />
      {secretsOpen ? (
        <>
          <TokenField
            label="Client secret"
            value={value.clientSecret}
            onChange={(clientSecret) => onChange({ ...value, clientSecret })}
            error={null}
            hint="Sealed once saved: it can be replaced, never shown again."
          />
          <TokenField
            label="Refresh token"
            value={value.refreshToken}
            onChange={(refreshToken) => onChange({ ...value, refreshToken })}
            error={null}
            hint="The hub uses it to renew the access token by itself, so it never expires on the server."
          />
          {stored && replacing && !oauthIdChanged(server, value.clientId) ? (
            <div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  onReplacing(false);
                  onChange({ ...value, clientSecret: '', refreshToken: '' });
                }}
              >
                Keep the current secret and token
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <div className="grid gap-[7px]">
          <span className="text-label font-medium text-dim">Client secret and refresh token</span>
          <SealedTokenRow
            aria-label="Client secret and refresh token"
            label="Both set · sealed, never shown again"
            actions={
              <Button variant="secondary" size="sm" onClick={() => onReplacing(true)}>
                Replace secrets
              </Button>
            }
          />
        </div>
      )}
      {incomplete ? (
        <Hint>
          Changing any OAuth field means entering the client ID, client secret and refresh token
          again.
        </Hint>
      ) : null}
    </div>
  );
};
