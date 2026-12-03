import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { ChipInput } from '@/components/ui/ChipInput';
import { CopyButton } from '@/components/ui/CopyButton';
import { Field } from '@/components/ui/Field';
import { SealedTokenRow } from '@/components/ui/SealedTokenRow';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { Segment } from '@/components/ui/SegmentedControl';
import { TextInput } from '@/components/ui/TextInput';

import { FieldError, Hint, TokenField } from '../../secrets/components/dialogParts';
import { useRedirectUri } from '../api/queries';
import type { AuthChoice, KeyChoice } from '../logic/mcpDraft';
import type { McpDraftState } from '../logic/useMcpDraft';
import type { OauthErrors, SignInAddress } from '../logic/oauthErrors';
import type { Connection } from '../logic/connectionState';
import type { DiscoveryView } from '../logic/useDiscovery';
import { McpAdvancedFields } from './McpAdvancedFields';
import { McpConnectionRow } from './McpConnectionRow';
import { McpDiscoveryNotice } from './McpDiscoveryNotice';
import { McpExtraParams } from './McpExtraParams';
import { TextField } from './McpServerFields';
import { OptionalMark } from './OptionalMark';
import type { McpServerView } from '@shared/validation/McpServer';

const authSegments: ReadonlyArray<Segment<AuthChoice>> = [
  { value: 'none', label: 'No key' },
  { value: 'key', label: 'API key' },
  { value: 'oauth', label: 'OAuth sign-in' },
];

/** How the hub signs in to the server: no key, an API key, or a browser sign-in with OAuth. */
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

/** The address to register as the redirect URL in the provider's OAuth app, with Copy. */
const CallbackUrl = (): ReactElement => {
  const redirect = useRedirectUri();
  const address = redirect.data?.redirectUri ?? '';
  return (
    <Field label="Callback URL">
      {(id) => (
        <>
          <div className="flex items-stretch gap-1.5">
            <TextInput
              id={id}
              readOnly
              value={address}
              className="min-w-0 flex-1 overflow-hidden font-mono text-ui text-ellipsis whitespace-nowrap text-prose ring-line-strong!"
            />
            <CopyButton
              text={address}
              look="box"
              variant="secondary"
              size="md"
              label="Copy callback URL"
              className="max-sm:min-h-11"
            />
          </div>
          {redirect.isError ? <FieldError message={redirect.error.message} marked /> : null}
          <Hint>Add this as the redirect URL in the provider’s OAuth app, if you made one.</Hint>
        </>
      )}
    </Field>
  );
};

/** The client secret: a password field, or, once the hub holds one, a sealed row (as the API key). */
const ClientSecret = ({
  server,
  value,
  onChange,
  choice,
  onChoice,
  error,
}: {
  readonly server: McpServerView | null;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly choice: KeyChoice;
  readonly onChoice: (choice: KeyChoice) => void;
  readonly error: string | null;
}): ReactElement => {
  if (server?.oauthClientSecretHeld === true && choice !== 'replace') {
    const removing = choice === 'remove';
    return (
      <div className="grid gap-[7px]">
        <span className="text-label font-medium text-dim">
          Client secret <OptionalMark />
        </span>
        <SealedTokenRow
          aria-label="Client secret"
          label={
            removing
              ? 'The secret is removed when you save. The sign-in then has no client secret.'
              : 'Secret set · sealed, never shown again'
          }
          actions={
            removing ? (
              <Button variant="ghost" size="sm" onClick={() => onChoice('keep')}>
                Keep the secret
              </Button>
            ) : (
              <>
                <Button variant="secondary" size="sm" onClick={() => onChoice('replace')}>
                  Replace secret
                </Button>
                <Button variant="ghost" size="sm" onClick={() => onChoice('remove')}>
                  Remove secret
                </Button>
              </>
            )
          }
        />
      </div>
    );
  }
  const replacing = server?.oauthClientSecretHeld === true;
  return (
    <div className="grid gap-2">
      <TokenField
        label={
          <>
            {replacing ? 'New client secret' : 'Client secret'} <OptionalMark />
          </>
        }
        value={value}
        onChange={onChange}
        error={error}
        markError
        hint="Sealed once saved: it can be replaced or removed, never shown again."
      />
      {replacing ? (
        <div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onChoice('keep');
              onChange('');
            }}
          >
            Keep the current secret
          </Button>
        </div>
      ) : null}
    </div>
  );
};

const scopesHint = (offered: ReadonlyArray<string>): ReactNode =>
  offered.length === 0 ? (
    'Empty asks for the server’s default.'
  ) : (
    <>
      The server offers: <span className="font-mono text-small">{offered.join(' ')}</span>. Empty
      asks for its default.
    </>
  );

const clientIdHint = (
  optional: boolean,
  discovery: DiscoveryView,
  registrationUrl: string,
): string => {
  if (optional) {
    return registrationUrl.trim() === ''
      ? 'From the provider’s OAuth app. Leave it empty and the hub registers itself. Not secret, so it stays visible once saved.'
      : 'From the provider’s OAuth app. Leave it empty and the hub registers itself at the Registration URL. Not secret, so it stays visible once saved.';
  }
  return discovery.phase === 'found'
    ? 'Needed here: the server does not register the hub by itself.'
    : 'Needed here, unless you enter a Registration URL under Advanced.';
};

export interface ConnectActions {
  readonly onReconnect: () => void;
  readonly onDisconnect: () => void;
  readonly onKeepSignIn: () => void;
  readonly onOpenAgain: () => void;
  readonly onStopWaiting: () => void;
}

/**
 * The OAuth sign-in section: what discovery found, the callback URL to register, the client, the
 * scopes and extra parameters, and the Connection row. The two sign-in addresses appear only when
 * discovery found none. Nothing here is sent until Save or Save and connect (McpServerDialog).
 */
export const OauthSection = ({
  server,
  state,
  discovery,
  addressesShown,
  clientIdOptional,
  errors,
  onAddressBlur,
  connection,
  host,
  now,
  actions,
}: {
  readonly server: McpServerView | null;
  readonly state: McpDraftState;
  readonly discovery: DiscoveryView;
  readonly addressesShown: boolean;
  readonly clientIdOptional: boolean;
  readonly errors: OauthErrors;
  readonly onAddressBlur: (which: SignInAddress) => void;
  readonly connection: Connection;
  readonly host: string;
  readonly now: number;
  readonly actions: ConnectActions;
}): ReactElement => {
  const { draft, set } = state;
  const offeredScopes = discovery.phase === 'found' ? discovery.found.scopesSupported : [];
  return (
    <div className="grid gap-3 border-t border-line pt-3">
      <div className="text-ui font-semibold text-fg">OAuth sign-in</div>
      <McpDiscoveryNotice
        view={discovery}
        registers={discovery.phase !== 'found' || discovery.found.registrationSupported}
      />
      {addressesShown ? (
        <>
          <TextField
            label="Authorize URL"
            value={draft.authorizeUrl}
            onChange={(authorizeUrl) => set({ authorizeUrl })}
            onBlur={() => onAddressBlur('authorizeUrl')}
            error={errors.authorizeUrl}
            placeholder="https://auth.example.com/oauth/authorize"
            hint="Where the owner signs in. From the provider’s OAuth docs."
          />
          <TextField
            label="Token URL"
            value={draft.tokenUrl}
            onChange={(tokenUrl) => set({ tokenUrl })}
            onBlur={() => onAddressBlur('tokenUrl')}
            error={errors.tokenUrl}
            placeholder="https://auth.example.com/oauth/token"
            hint="Where the hub trades the sign-in for tokens and renews them."
          />
        </>
      ) : null}
      <CallbackUrl />
      <TextField
        label={
          clientIdOptional ? (
            <>
              Client ID <OptionalMark />
            </>
          ) : (
            'Client ID'
          )
        }
        value={draft.clientId}
        onChange={(clientId) => set({ clientId })}
        error={errors.clientId}
        placeholder=""
        hint={clientIdHint(clientIdOptional, discovery, draft.registrationUrl)}
      />
      <ClientSecret
        server={server}
        value={draft.clientSecret}
        onChange={(clientSecret) => set({ clientSecret })}
        choice={draft.secretChoice}
        onChoice={(secretChoice) => set({ secretChoice })}
        error={errors.clientSecret}
      />
      <Field
        label={
          <>
            Scopes <OptionalMark />
          </>
        }
      >
        {(id) => (
          <>
            <ChipInput
              id={id}
              values={draft.scopes}
              onValuesChange={(scopes) => set({ scopes })}
              placeholder="Type a scope, then Enter"
            />
            <FieldError message={errors.scopes} marked />
            <Hint>{scopesHint(offeredScopes)}</Hint>
          </>
        )}
      </Field>
      <McpExtraParams
        rows={draft.extraParams}
        errors={errors}
        onAdd={state.addParam}
        onChange={state.setParam}
        onRemove={state.removeParam}
      />
      <McpAdvancedFields
        draft={draft}
        errors={errors}
        onChange={set}
        onBlurAddress={onAddressBlur}
      />
      <McpConnectionRow connection={connection} host={host} now={now} {...actions} />
    </div>
  );
};
