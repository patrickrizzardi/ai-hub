import { mcpUrlProblem } from '@shared/validation/McpServer';

import type { ApiError } from '../../library/api/http';
import { issueFor } from '../../secrets/components/dialogParts';
import type { McpDraft } from './mcpDraft';
import type { DiscoveryView } from './useDiscovery';

export type SignInAddress = 'authorizeUrl' | 'tokenUrl' | 'registrationUrl';

export interface OauthErrors {
  readonly authorizeUrl: string | null;
  readonly tokenUrl: string | null;
  readonly registrationUrl: string | null;
  readonly tokenPath: string | null;
  readonly clientId: string | null;
  readonly clientSecret: string | null;
  readonly scopes: string | null;
  /** The hub's refusal of an extra parameter, by the name sent. */
  readonly extraParam: (name: string) => string | null;
  /** The message for a name used on two rows, shown at the later row. */
  readonly duplicateRowIds: ReadonlySet<number>;
}

const addressFormat = (example: string): string =>
  `This needs to be an https address, such as https://auth.example.com/oauth/${example}.`;
const ADDRESS_MISSING = 'Needed: the hub found no sign-in details at the server’s address.';
const CLIENT_ID_MISSING = 'Needed: enter the client ID from the provider’s OAuth app.';

/** Rows whose name repeats an earlier row's: the hub keeps one value per name, so it is refused here. */
const duplicateRows = (draft: McpDraft): Set<number> => {
  const seen = new Set<string>();
  const later = new Set<number>();
  for (const row of draft.extraParams) {
    const name = row.name.trim();
    if (name === '') {
      continue;
    }
    if (seen.has(name)) {
      later.add(row.rowId);
    }
    seen.add(name);
  }
  return later;
};

const addressError = ({
  value,
  example,
  shown,
  required,
  blurred,
  submitted,
}: {
  readonly value: string;
  readonly example: string;
  readonly shown: boolean;
  /** Whether leaving it empty is an error on submit (the sign-in addresses; not the Registration URL). */
  readonly required: boolean;
  readonly blurred: boolean;
  readonly submitted: boolean;
}): string | null => {
  if (!shown) {
    return null;
  }
  if (value.trim() === '') {
    return submitted && required ? ADDRESS_MISSING : null;
  }
  return (blurred || submitted) && mcpUrlProblem(value.trim()) !== null
    ? addressFormat(example)
    : null;
};

/**
 * What is wrong with the OAuth fields. The two sign-in addresses are checked as the owner leaves
 * them (`blurred`), everything else on submit; the hub's refusal of a field lands under it too, so
 * what the hub says is never lost. The hub stays the authority.
 */
export const oauthErrorsOf = ({
  draft,
  addressesShown,
  clientIdRequired,
  blurred,
  submitted,
  refusal,
}: {
  readonly draft: McpDraft;
  readonly addressesShown: boolean;
  readonly clientIdRequired: boolean;
  readonly blurred: ReadonlyArray<SignInAddress>;
  readonly submitted: boolean;
  readonly refusal: ApiError | null;
}): OauthErrors => ({
  authorizeUrl:
    addressError({
      value: draft.authorizeUrl,
      example: 'authorize',
      shown: addressesShown,
      required: true,
      blurred: blurred.includes('authorizeUrl'),
      submitted,
    }) ?? issueFor(refusal, 'oauthSettings.authorizeUrl'),
  tokenUrl:
    addressError({
      value: draft.tokenUrl,
      example: 'token',
      shown: addressesShown,
      required: true,
      blurred: blurred.includes('tokenUrl'),
      submitted,
    }) ?? issueFor(refusal, 'oauthSettings.tokenUrl'),
  registrationUrl:
    addressError({
      value: draft.registrationUrl,
      example: 'register',
      shown: true,
      required: false,
      blurred: blurred.includes('registrationUrl'),
      submitted,
    }) ?? issueFor(refusal, 'oauthSettings.registrationUrl'),
  tokenPath: issueFor(refusal, 'oauthSettings.tokenPath'),
  clientId:
    submitted && clientIdRequired && draft.clientId.trim() === ''
      ? CLIENT_ID_MISSING
      : issueFor(refusal, 'clientId'),
  clientSecret: issueFor(refusal, 'clientSecret'),
  scopes: issueFor(refusal, 'oauthSettings.scope'),
  extraParam: (name) => issueFor(refusal, `oauthSettings.extraParams.${name}`),
  duplicateRowIds: submitted ? duplicateRows(draft) : new Set(),
});

/** Whether any address field is wrong: the foot says so, because Save and Connect are held. */
export const addressesWrong = (errors: OauthErrors): boolean =>
  errors.authorizeUrl !== null || errors.tokenUrl !== null || errors.registrationUrl !== null;

/** Whether the two sign-in addresses are asked for: discovery found none, or could not look. */
export const addressesShownOf = (view: DiscoveryView): boolean =>
  view.phase === 'notFound' || view.phase === 'failed';

/**
 * Whether the client ID must be entered: the hub cannot register itself with the server. A
 * Registration URL is how it can, and while nothing is known of the server's sign-in nothing is
 * demanded.
 */
export const clientIdRequiredOf = (draft: McpDraft, view: DiscoveryView): boolean => {
  if (draft.registrationUrl.trim() !== '') {
    return false;
  }
  return view.phase === 'found' ? !view.found.registrationSupported : addressesShownOf(view);
};
