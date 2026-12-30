import type { ReactElement } from 'react';

import { Field } from '@/components/ui/Field';
import { TextInput } from '@/components/ui/TextInput';

import type { ServerRow } from '../api/types';
import type { ServerDraft, ServerField, ServerProblems } from '../logic/serverForm';
import { FieldError, FieldHint } from './FieldNote';
import { KeyField } from './KeyField';
import { LINK_CLASS_TIGHT } from '@/components/ui/linkClass';
import { cx } from '@/lib/cx';

export const ServerFormFields = ({
  draft,
  problems,
  stored,
  keyLabel,
  keyHint,
  onEdit,
  onKeyBlur,
}: {
  readonly draft: ServerDraft;
  readonly problems: ServerProblems;
  readonly stored: ServerRow | null;
  readonly keyLabel: string;
  readonly keyHint: string;
  readonly onEdit: (field: ServerField, value: string) => void;
  readonly onKeyBlur: () => void;
}): ReactElement => (
  <>
    <Field label="Name">
      {(controlId) => (
        <>
          <TextInput
            id={controlId}
            name="name"
            value={draft.name}
            className="max-w-[220px]"
            aria-invalid={problems.name !== undefined}
            aria-describedby={`${controlId}-note`}
            autoComplete="off"
            onChange={(event) => onEdit('name', event.target.value)}
          />
          {problems.name === undefined ? null : (
            <FieldError id={`${controlId}-note`}>{problems.name}</FieldError>
          )}
        </>
      )}
    </Field>
    <div className="grid grid-cols-[minmax(0,1fr)_110px] items-start gap-2.5">
      <Field label="Host">
        {(controlId) => (
          <>
            <TextInput
              id={controlId}
              name="host"
              value={draft.host}
              className="font-mono text-label"
              placeholder="web2.example.net"
              aria-invalid={problems.host !== undefined}
              aria-describedby={`${controlId}-note`}
              autoCapitalize="off"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onEdit('host', event.target.value)}
            />
            {problems.host === undefined ? null : (
              <FieldError id={`${controlId}-note`}>{problems.host}</FieldError>
            )}
          </>
        )}
      </Field>
      <Field label="Port">
        {(controlId) => (
          <>
            <TextInput
              id={controlId}
              name="port"
              value={draft.port}
              inputMode="numeric"
              className="font-mono text-label"
              aria-invalid={problems.port !== undefined}
              aria-describedby={`${controlId}-note`}
              autoComplete="off"
              onChange={(event) => onEdit('port', event.target.value)}
            />
            {problems.port === undefined ? null : (
              <FieldError id={`${controlId}-note`}>{problems.port}</FieldError>
            )}
          </>
        )}
      </Field>
    </div>
    <Field label="SSH user">
      {(controlId) => (
        <>
          <TextInput
            id={controlId}
            name="sshUser"
            value={draft.sshUser}
            className="max-w-[220px] font-mono text-label"
            placeholder="deploy"
            aria-invalid={problems.sshUser !== undefined}
            aria-describedby={`${controlId}-note`}
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onEdit('sshUser', event.target.value)}
          />
          {problems.sshUser === undefined ? (
            <FieldHint id={`${controlId}-note`}>
              A user made for agents, with only the rights the work needs.
            </FieldHint>
          ) : (
            <FieldError id={`${controlId}-note`}>{problems.sshUser}</FieldError>
          )}
        </>
      )}
    </Field>
    {stored?.keyFingerprint === null || stored === null ? null : (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-dim">
        <span>Current key</span>
        <span className="font-mono [overflow-wrap:anywhere] text-prose">
          {stored.keyFingerprint}
        </span>
        {draft.privateKey === '' ? null : (
          <button
            type="button"
            className={cx(LINK_CLASS_TIGHT, 'border-0 bg-transparent p-0 text-label')}
            onClick={() => {
              onEdit('privateKey', '');
            }}
          >
            Keep current key
          </button>
        )}
      </div>
    )}
    <KeyField
      label={keyLabel}
      value={draft.privateKey}
      onValueChange={(value) => onEdit('privateKey', value)}
      onBlur={onKeyBlur}
      problem={problems.privateKey}
      hint={keyHint}
    />
    {stored === null ? null : (
      <FieldHint>Changing host or port fetches the host key again: confirm it once more.</FieldHint>
    )}
  </>
);
