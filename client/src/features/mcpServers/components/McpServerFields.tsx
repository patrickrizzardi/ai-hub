import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { SealedTokenRow } from '@/components/ui/SealedTokenRow';
import { TextInput } from '@/components/ui/TextInput';

import { FieldError, Hint, TokenField } from '../../secrets/components/dialogParts';
import type { KeyChoice } from '../logic/mcpDraft';
import type { McpServerView } from '@shared/validation/McpServer';

/** One line of text the dialog sets, with the hub's refusal and a hint under it. */
export const TextField = ({
  label,
  value,
  onChange,
  onBlur,
  error,
  hint,
  placeholder,
  narrow = false,
  optional = false,
}: {
  readonly optional?: boolean;
  readonly label: ReactNode;
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** When the owner leaves the field: the Address looks up the server's sign-in then. */
  readonly onBlur?: () => void;
  readonly error: string | null;
  readonly hint: ReactNode;
  readonly placeholder: string;
  readonly narrow?: boolean;
}): ReactElement => (
  <Field label={label} optional={optional}>
    {(controlId) => (
      <>
        <TextInput
          id={controlId}
          value={value}
          className={narrow ? 'max-w-[260px] font-mono text-ui' : 'font-mono text-ui'}
          placeholder={placeholder}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error === null ? undefined : true}
          aria-describedby={`${controlId}-note`}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
        />
        <FieldError id={`${controlId}-note`} message={error} marked />
        {hint === null ? null : <Hint>{hint}</Hint>}
      </>
    )}
  </Field>
);

export const NameField = ({
  value,
  onChange,
  error,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error: string | null;
}): ReactElement => (
  <TextField
    label="Name"
    value={value}
    onChange={onChange}
    error={error}
    placeholder="meshy"
    narrow
    hint={`Lowercase letters, digits and “_”, starting with a letter. Agents see its tools as mcp__${value === '' ? 'name' : value}__tool.`}
  />
);

export const AddressField = ({
  value,
  onChange,
  onBlur,
  error,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onBlur: () => void;
  readonly error: string | null;
}): ReactElement => (
  <TextField
    label="Address"
    value={value}
    onChange={onChange}
    onBlur={onBlur}
    error={error}
    placeholder="https://mcp.example.com/mcp"
    hint="An https address. The key goes in the API key field, not in the address."
  />
);

export interface KeyWords {
  readonly label: string;
  readonly newLabel: string;
  readonly sealed: string;
  readonly removing: string;
  readonly replace: string;
  readonly remove: string;
  readonly keep: string;
  readonly keepCurrent: string;
  readonly replaceHint: string;
  readonly newHint: ReactNode;
  readonly optionalWhenNew: boolean;
}

export const apiKeyWords: KeyWords = {
  label: 'API key',
  newLabel: 'New API key',
  sealed: 'Key set · sealed, never shown again',
  removing: 'The key is removed when you save. The server is then called with no key.',
  replace: 'Replace key',
  remove: 'Remove key',
  keep: 'Keep the key',
  keepCurrent: 'Keep the current key',
  replaceHint: 'Replaces the saved key and clears the last Test.',
  newHint:
    'Sent as a Bearer key. Once saved it is sealed: it can be replaced or removed, never shown again.',
  optionalWhenNew: true,
};

const StoredKey = ({
  words,
  removing,
  onChoice,
}: {
  readonly words: KeyWords;
  readonly removing: boolean;
  readonly onChoice: (choice: KeyChoice) => void;
}): ReactElement => (
  <div className="grid gap-[7px]">
    <span className="text-label font-medium text-dim">{words.label}</span>
    {removing ? (
      <SealedTokenRow
        aria-label={words.label}
        label={words.removing}
        actions={
          <Button variant="ghost" size="sm" onClick={() => onChoice('keep')}>
            {words.keep}
          </Button>
        }
      />
    ) : (
      <SealedTokenRow
        aria-label={words.label}
        label={words.sealed}
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => onChoice('replace')}>
              {words.replace}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onChoice('remove')}>
              {words.remove}
            </Button>
          </>
        }
      />
    )}
  </div>
);

export const KeyFields = ({
  server,
  value,
  onChange,
  choice,
  onChoice,
  error,
  words = apiKeyWords,
  held = server?.auth === 'key',
}: {
  readonly server: McpServerView | null;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly choice: KeyChoice;
  readonly onChoice: (choice: KeyChoice) => void;
  readonly error: string | null;
  readonly words?: KeyWords;
  readonly held?: boolean;
}): ReactElement => {
  if (held && choice !== 'replace') {
    return <StoredKey words={words} removing={choice === 'remove'} onChoice={onChoice} />;
  }
  return (
    <div className="grid gap-2">
      <TokenField
        label={held ? words.newLabel : words.label}
        optional={!held && words.optionalWhenNew}
        value={value}
        onChange={onChange}
        error={error}
        markError
        hint={held ? words.replaceHint : words.newHint}
      />
      {held ? (
        <div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onChoice('keep');
              onChange('');
            }}
          >
            {words.keepCurrent}
          </Button>
        </div>
      ) : null}
    </div>
  );
};
